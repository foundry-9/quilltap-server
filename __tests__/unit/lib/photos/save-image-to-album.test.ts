/**
 * saveImageToAlbum — content-hash dedup regression, and provenance from the
 * link's meta.
 *
 * The save path must hash the *actual stored bytes* and use that hash for both
 * the re-save dedup guard and the linkBlobContent write — not a hash recorded
 * elsewhere, which can diverge from the stored bytes across a transcode.
 *
 * Refactor 4.17 Phase 8 part 2: the picture is read from its link (bytes,
 * name, type) and its provenance from the link's meta, else another link's
 * to the same bytes (the old "sister row"), with no `files` row read or
 * written; a picture nobody wrote meta for is saved without provenance.
 */

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/mount-index/read-file', () => ({
  readMountFileBytes: jest.fn(),
}));

jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn().mockResolvedValue('folder-id'),
}));

jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
}));

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: jest.fn().mockImplementation(async (_mp: string, p: string) => p),
}));

jest.mock('@/lib/photos/chunk-extracted-text', () => ({
  chunkAndInsertExtractedText: jest.fn().mockResolvedValue({ chunksCreated: 1, plainTextLength: 10 }),
}));

import { saveImageToAlbum, SaveImageToAlbumError } from '@/lib/photos/save-image-to-album';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { getRepositories } from '@/lib/repositories/factory';
import { sha256OfBuffer } from '@/lib/utils/sha256';

const mockReadBytes = readMountFileBytes as jest.Mock;
const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;

const INPUT_SHA = 'a'.repeat(64);
const BYTES = Buffer.from('the-real-stored-bytes');
const BYTES_SHA = sha256OfBuffer(BYTES);

/** The picture being saved: a link with no files row behind it. */
const SOURCE_LINK = {
  id: 'link-1',
  fileId: 'content-1',
  mountPointId: 'mp-lantern',
  relativePath: 'images/kettle.webp',
  fileName: 'kettle.webp',
  originalFileName: 'kettle.png',
  originalMimeType: 'image/png',
  sha256: INPUT_SHA,
};

const META = {
  linkId: 'link-1',
  category: 'IMAGE' as const,
  source: 'GENERATED' as const,
  generationPrompt: 'a copper kettle',
  generationRevisedPrompt: null,
  generationModel: 'grok-image-v2',
  tags: [],
};

const attribution = { name: 'You', id: 'user-1', role: 'user' as const };

function buildRepos(
  photoLinks: Array<{ sha256: string; relativePath: string; id: string; createdAt: string }> = [],
  opts: { meta?: Record<string, unknown> | null; sisters?: Array<{ link: Record<string, unknown>; meta: Record<string, unknown> | null }> } = {},
) {
  const meta = opts.meta === undefined ? META : opts.meta;
  const sisters = opts.sisters ?? [];
  const sisterMeta = new Map(sisters.filter((s) => s.meta).map((s) => [s.link.id as string, s.meta]));
  return {
    docMountPoints: {
      findById: jest.fn().mockResolvedValue({ id: 'mp-1', name: 'Quilltap General' }),
      refreshStats: jest.fn().mockResolvedValue(undefined),
    },
    docMountFileLinks: {
      findByMountPointId: jest.fn().mockResolvedValue(photoLinks),
      findByIdWithContent: jest.fn(async (id: string) => (id === SOURCE_LINK.id ? SOURCE_LINK : null)),
      findBySha256: jest.fn(async () => [SOURCE_LINK, ...sisters.map((s) => s.link)]),
      linkBlobContent: jest.fn(async (input: { relativePath: string; sha256: string; extractedText: string }) => ({
        link: { id: 'new-link', relativePath: input.relativePath, sha256: input.sha256 },
      })),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async (ids: string[]) => {
        const out = new Map<string, unknown>();
        for (const id of ids) {
          if (id === SOURCE_LINK.id && meta) out.set(id, meta);
          else if (sisterMeta.has(id)) out.set(id, sisterMeta.get(id));
        }
        return out;
      }),
    },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
    docMountBlobs: { readDataByFileId: jest.fn() },
    files: {
      create: jest.fn(),
      findById: jest.fn(),
      findBySha256: jest.fn(),
      findByIdOrMountLinkId: jest.fn(),
    },
    chats: { findById: jest.fn() },
  };
}

function markdownOf(repos: ReturnType<typeof buildRepos>): string {
  return repos.docMountFileLinks.linkBlobContent.mock.calls[0][0].extractedText;
}

describe('saveImageToAlbum content-hash dedup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReadBytes.mockResolvedValue({ bytes: BYTES });
  });

  it('records and returns the hash of the stored bytes, not a recorded hash', async () => {
    const repos = buildRepos();
    mockGetRepositories.mockReturnValue(repos as any);

    const result = await saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution });

    expect(BYTES_SHA).not.toBe(INPUT_SHA);
    expect(result.sha256).toBe(BYTES_SHA);
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ mountPointId: 'mp-1', sha256: BYTES_SHA, data: BYTES })
    );
  });

  it('treats a prior photos/ link with the same stored-bytes hash as a duplicate', async () => {
    const repos = buildRepos([
      { id: 'existing', sha256: BYTES_SHA, relativePath: 'photos/old.webp', createdAt: '2026-05-15T00:00:00.000Z' },
    ]);
    mockGetRepositories.mockReturnValue(repos as any);

    await expect(
      saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution })
    ).rejects.toMatchObject({ code: 'ALREADY_SAVED' } as Partial<SaveImageToAlbumError>);
    expect(repos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
  });

  it('does NOT treat a prior link carrying only the old input hash as a duplicate', async () => {
    // A pre-fix link whose recorded sha is the input hash must no longer block a
    // save — dedup keys on the bytes hash now.
    const repos = buildRepos([
      { id: 'stale', sha256: INPUT_SHA, relativePath: 'photos/old.webp', createdAt: '2026-05-15T00:00:00.000Z' },
    ]);
    mockGetRepositories.mockReturnValue(repos as any);

    const result = await saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution });
    expect(result.linkId).toBe('new-link');
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledTimes(1);
  });
});

describe('saveImageToAlbum provenance from link meta (refactor 4.17 Phase 8 part 2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockReadBytes.mockResolvedValue({ bytes: BYTES });
  });

  it('saves a picture with no files row, its prompt and model from the link meta', async () => {
    const repos = buildRepos();
    mockGetRepositories.mockReturnValue(repos as any);

    const result = await saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution });

    expect(result.fileId).toBe('link-1');
    expect(markdownOf(repos)).toContain('a copper kettle');
    expect(markdownOf(repos)).toContain('grok-image-v2');
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ originalFileName: 'kettle.png', originalMimeType: 'image/webp', storedMimeType: 'image/webp' })
    );
    expect(mockReadBytes).toHaveBeenCalledWith('mp-lantern', 'images/kettle.webp');
    // No row read and none written (the old fallback ingested one).
    expect(repos.files.findByIdOrMountLinkId).not.toHaveBeenCalled();
    expect(repos.files.findBySha256).not.toHaveBeenCalled();
    expect(repos.files.create).not.toHaveBeenCalled();
  });

  it('borrows the provenance of another link to the same bytes when the link has none', async () => {
    const repos = buildRepos([], {
      meta: null,
      sisters: [
        { link: { ...SOURCE_LINK, id: 'doc-link', mountPointId: 'mp-docs' }, meta: { ...META, linkId: 'doc-link', category: 'DOCUMENT', generationPrompt: 'wrong one' } },
        { link: { ...SOURCE_LINK, id: 'gen-link', mountPointId: 'mp-gen' }, meta: { ...META, linkId: 'gen-link', generationPrompt: 'a brass lantern' } },
      ],
    });
    mockGetRepositories.mockReturnValue(repos as any);

    await saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution });

    expect(markdownOf(repos)).toContain('a brass lantern');
    expect(markdownOf(repos)).not.toContain('wrong one');
  });

  it('saves an image nobody wrote meta for, without provenance', async () => {
    const repos = buildRepos([], { meta: null });
    mockGetRepositories.mockReturnValue(repos as any);

    const result = await saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution });

    expect(result.linkId).toBe('new-link');
    expect(markdownOf(repos)).not.toContain('a copper kettle');
    expect(repos.files.create).not.toHaveBeenCalled();
  });

  it('refuses a file whose meta says it is not an image', async () => {
    const repos = buildRepos([], { meta: { ...META, category: 'DOCUMENT' } });
    mockGetRepositories.mockReturnValue(repos as any);

    await expect(saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution }))
      .rejects.toMatchObject({ code: 'NOT_AN_IMAGE' } as Partial<SaveImageToAlbumError>);
  });

  it('answers IMAGE_NOT_FOUND for an id that names no stored file', async () => {
    const repos = buildRepos();
    mockGetRepositories.mockReturnValue(repos as any);

    await expect(saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'nothing', attribution }))
      .rejects.toMatchObject({ code: 'IMAGE_NOT_FOUND' } as Partial<SaveImageToAlbumError>);
  });
});

describe('saveImageToAlbum in the job child (#1072)', () => {
  afterEach(() => {
    delete process.env.QUILLTAP_JOB_CHILD;
  });

  it('refuses before it reads or buffers anything', async () => {
    jest.clearAllMocks();
    process.env.QUILLTAP_JOB_CHILD = '1';
    await expect(saveImageToAlbum({ mountPointId: 'mp-1', fileId: 'link-1', attribution })).rejects.toThrow('runs in the parent');
    expect(mockGetRepositories).not.toHaveBeenCalled();
  });
});
