/**
 * Auto-describe on the stored file (refactor 4.17 Phase 8 part 2): it is
 * handed the upload's link id, reads the link (its stored type, its bytes),
 * skips a file whose link already has a caption (`storedFileCaption`), and
 * writes the description onto the blank links of the same content.
 */

import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  generateImageDescription: jest.fn(),
}));

jest.mock('@/lib/photos/chunk-extracted-text', () => ({
  chunkAndInsertExtractedText: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}));

jest.mock('@/lib/files/stored-file-ref', () => ({
  ...jest.requireActual('@/lib/files/stored-file-ref'),
  readStoredFileBytes: jest.fn(),
}));

const mockGenerate = generateImageDescription as jest.MockedFunction<typeof generateImageDescription>;
const mockChunk = chunkAndInsertExtractedText as jest.MockedFunction<typeof chunkAndInsertExtractedText>;
const mockEnqueueEmbedding = enqueueEmbeddingJobsForMountPoint as jest.MockedFunction<
  typeof enqueueEmbeddingJobsForMountPoint
>;
const mockReadBytes = readStoredFileBytes as jest.MockedFunction<typeof readStoredFileBytes>;

const SHA = 'a'.repeat(64);

const UPLOAD_LINK = {
  id: 'link-chat',
  fileId: 'mfile-1',
  mountPointId: 'mp-uploads',
  relativePath: 'chat/photo.webp',
  fileName: 'photo.webp',
  originalFileName: 'photo.png',
  originalMimeType: 'image/png',
  description: '',
  extractedText: '',
  sha256: SHA,
  fileSizeBytes: 100,
};

function buildRepos(link: Record<string, unknown> | null = UPLOAD_LINK) {
  return {
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async () => new Map()),
    },
    docMountFiles: {
      findBySha256: jest.fn(),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => (link && ids.includes(link.id as string) ? [link] : [])),
      findByFileId: jest.fn(async (): Promise<unknown[]> => []),
      update: jest.fn(),
    },
  };
}

describe('autoDescribeChatImageAttachment', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReadBytes.mockResolvedValue({ bytes: Buffer.from('imagebytes') } as never);
  });

  it('skips when no stored file has the link id', async () => {
    const repos = buildRepos(null);

    const result = await autoDescribeChatImageAttachment({ linkId: 'missing', userId: 'user-1', repos: repos as any });

    expect(result.skipReason).toBe('not-found');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('skips non-image files', async () => {
    const repos = buildRepos({ ...UPLOAD_LINK, fileName: 'ledger.pdf', relativePath: 'chat/ledger.pdf', originalMimeType: 'application/pdf' });

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any });

    expect(result.skipReason).toBe('not-image');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  describe('a picture that is closed to embedding', () => {
    const closed = { ...UPLOAD_LINK, allowEmbed: false };

    it.each([
      ['by its flag', closed],
      ['in a folder that closes it', { ...closed, relativePath: 'Disguises/images/photo.webp', allowCharacterRead: false }],
      ['as a drawing that characters may not read', { ...closed, relativePath: 'Disguises/plan.svg', fileName: 'plan.svg', originalMimeType: 'image/svg+xml', allowCharacterRead: false }],
    ])('%s: is not read and not sent', async (_how, link) => {
      const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: buildRepos(link) as any });

      expect(result).toEqual({ linksUpdated: 0, description: null, skipReason: 'closed' });
      expect(mockReadBytes).not.toHaveBeenCalled();
      expect(mockGenerate).not.toHaveBeenCalled();
    });

    it.each([
      ['somebody asked for its description', closed, true],
      // Never embedded, because its source is code; the picture is open.
      ['it is an ordinary drawing', { ...closed, relativePath: 'chat/plan.svg', fileName: 'plan.svg', originalMimeType: 'image/svg+xml', allowCharacterRead: true }, undefined],
    ])('is sent when %s', async (_why, link, askedFor) => {
      mockGenerate.mockResolvedValue({ type: 'image_description', imageDescription: 'A plan.' } as never);

      const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: buildRepos(link) as any, askedFor });

      expect(mockGenerate).toHaveBeenCalledTimes(1);
      expect(result.description).toBe('A plan.');
    });
  });

  it('skips a file whose link already carries a caption', async () => {
    const repos = buildRepos({ ...UPLOAD_LINK, description: 'already done' });

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any });

    expect(result.skipReason).toBe('already-described');
    expect(mockReadBytes).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('describes the image and updates blank links + queues embeddings', async () => {
    const repos = buildRepos();
    repos.docMountFiles.findBySha256.mockResolvedValue({ id: 'mfile-1', sha256: SHA });
    repos.docMountFileLinks.findByFileId.mockResolvedValue([
      // Chat upload link — blank extractedText. Should be updated.
      { id: 'link-chat', mountPointId: 'mp-uploads', relativePath: 'chat/photo.webp', extractedText: '' },
      // Kept-image link — has Markdown extractedText. Should be left alone.
      { id: 'link-kept', mountPointId: 'mp-vault', extractedText: '---\ntags: []\n---\nhello' },
    ]);
    repos.docMountFileLinks.update.mockResolvedValue(undefined);
    mockGenerate.mockResolvedValue({
      type: 'image_description',
      imageDescription: 'A nice photo.',
      processingMetadata: {
        usedImageDescriptionLLM: true,
        usedUncensoredFallback: false,
        originalFilename: 'photo.png',
        originalMimeType: 'image/webp',
      },
    });
    mockChunk.mockResolvedValue({ chunksCreated: 1, plainTextLength: 12 });
    mockEnqueueEmbedding.mockResolvedValue(1);

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any, chatId: 'chat-1' });

    expect(result.linksUpdated).toBe(1);
    expect(result.description).toBe('A nice photo.');
    // The vision call is handed the stored bytes under the link's id and stored type.
    expect(mockGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'link-chat', mimeType: 'image/webp', filepath: '/api/v1/files/link-chat', data: Buffer.from('imagebytes').toString('base64') }),
      repos,
      'user-1',
      { chatId: 'chat-1', freshLook: false },
    );
    expect(repos.docMountFiles.findBySha256).toHaveBeenCalledWith(SHA);
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
      'link-chat',
      expect.objectContaining({
        description: 'A nice photo.',
        extractedText: 'A nice photo.',
        extractionStatus: 'converted',
      })
    );
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalledWith('link-kept', expect.anything());
    expect(mockChunk).toHaveBeenCalledTimes(1);
    // The chunker locks the link's path, so it is handed the path as well.
    expect(mockChunk).toHaveBeenCalledWith(expect.objectContaining({
      linkId: 'link-chat', mountPointId: 'mp-uploads', relativePath: 'chat/photo.webp', extractedText: 'A nice photo.',
    }));
    expect(mockEnqueueEmbedding).toHaveBeenCalledWith('mp-uploads');
  });

  it('gives an SVG kept as a document a caption and no text of its own, past a picture of the same bytes (#1014)', async () => {
    const drawing = {
      ...UPLOAD_LINK, id: 'link-svg', fileId: 'mfile-doc', relativePath: 'chat/map.svg', fileName: 'map.svg',
      originalFileName: 'map.svg', originalMimeType: 'image/svg+xml', fileType: 'txt', source: 'database',
    };
    const repos = buildRepos(drawing);
    // The hash finds the album's copy, a blob, whose content row is another.
    repos.docMountFiles.findBySha256.mockResolvedValue({ id: 'mfile-blob', sha256: SHA });
    const kept = { ...drawing, id: 'link-kept', fileId: 'mfile-blob', fileType: 'blob', extractedText: 'Kept by Hester Vane' };
    repos.docMountFileLinks.findByFileId.mockImplementation((async (id: string) => (id === 'mfile-doc' ? [drawing] : [kept])) as never);
    mockGenerate.mockResolvedValue({ type: 'image_description', imageDescription: 'A map of the harbour.' });

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-svg', userId: 'user-1', repos: repos as any });

    expect(result).toEqual({ linksUpdated: 1, description: 'A map of the harbour.' });
    expect(repos.docMountFileLinks.update.mock.calls).toEqual([
      ['link-svg', { description: 'A map of the harbour.', descriptionUpdatedAt: expect.any(String) }],
    ]);
    expect(mockChunk).not.toHaveBeenCalled();
    expect(mockEnqueueEmbedding).not.toHaveBeenCalled();
  });

  it('passes freshLook to the describer, so a prompt on file is not reused (#661)', async () => {
    const repos = buildRepos();
    repos.docMountFiles.findBySha256.mockResolvedValue(null);
    mockGenerate.mockResolvedValue({ type: 'image_description', imageDescription: 'What was drawn.' });

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any, freshLook: true });

    expect(result.description).toBe('What was drawn.');
    expect(mockGenerate).toHaveBeenCalledWith(expect.anything(), repos, 'user-1', { chatId: undefined, freshLook: true });
  });

  it('with save: false, describes past a caption and writes nothing (#661)', async () => {
    const repos = buildRepos({ ...UPLOAD_LINK, description: 'Story background for: The Lodge' });
    mockGenerate.mockResolvedValue({ type: 'image_description', imageDescription: '  A dim dining room.  ' });

    const result = await autoDescribeChatImageAttachment({
      linkId: 'link-chat', userId: 'user-1', repos: repos as any, freshLook: true, save: false,
    });

    expect(result).toEqual({ linksUpdated: 0, description: 'A dim dining room.' });
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(repos.docMountFiles.findBySha256).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
    expect(mockChunk).not.toHaveBeenCalled();
    expect(mockEnqueueEmbedding).not.toHaveBeenCalled();
  });

  it('returns no-bytes when the stored bytes cannot be read', async () => {
    const repos = buildRepos();
    mockReadBytes.mockResolvedValue(null);

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any });

    expect(result.skipReason).toBe('no-bytes');
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('returns describe-failed when the vision LLM cannot produce a description', async () => {
    const repos = buildRepos();
    mockGenerate.mockResolvedValue({
      type: 'unsupported',
      error: 'No vision profile configured',
    });

    const result = await autoDescribeChatImageAttachment({ linkId: 'link-chat', userId: 'user-1', repos: repos as any });

    expect(result.skipReason).toBe('describe-failed');
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
  });
});
