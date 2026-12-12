/**
 * @jest-environment node
 *
 * Bug 117 — a chat upload's FileEntry must record the hash of the bytes that
 * were actually stored.
 *
 * `uploadChatFile` hashed the input buffer and let the storage bridge
 * transcode afterwards, so every bitmap the bridge converted to WebP produced
 * a `files` row whose `sha256` named bytes that exist nowhere. `files` then
 * spoke input-hash while the mount index spoke stored-hash, and every join
 * between them — the one that carries an auto-description into the search
 * index, and the one `describe_image` / `show_image` use to resolve a mount
 * link back to its FileEntry — returned an empty result its caller read as
 * "no such file". In the instance that surfaced this, 118 of 239 uploaded
 * images, all of them converted WebP.
 *
 * These tests run the *real* transcode (the same `transcodeToWebP` the bridge
 * calls) against a real PNG, and stub only the bridge itself — hashing
 * whatever bytes it is handed, exactly as the real one does.
 */

import sharp from 'sharp';
import { createHash } from 'crypto';

import { uploadChatFile } from '@/lib/chat-files';
import { getRepositories } from '@/lib/repositories/factory';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { getInheritedTags } from '@/lib/files/tag-inheritance';

jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn().mockResolvedValue({
    describedFileEntry: false,
    linksUpdated: 0,
    description: null,
  }),
}));

const USER_ID = '11111111-1111-1111-1111-111111111111';
const CHAT_ID = '22222222-2222-2222-2222-222222222222';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** A real 8x8 PNG — small, but genuinely PNG-encoded, so sharp converts it. */
async function makePng(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 12, g: 90, b: 60 } },
  })
    .png()
    .toBuffer();
}

function fileFrom(buffer: Buffer, name: string, type: string): File {
  return new File([new Uint8Array(buffer)], name, { type });
}

/**
 * Repositories stub. `files.create` records what it was asked to write so the
 * assertions can read the row that would have been persisted.
 */
function stubRepos() {
  const created: Array<Record<string, unknown>> = [];
  const repos = {
    files: {
      findBySha256: jest.fn(async () => [] as unknown[]),
      findByFilenameInProject: jest.fn(async () => [] as unknown[]),
      findByProjectId: jest.fn(async () => [] as unknown[]),
      findById: jest.fn(async () => null),
      findByIds: jest.fn(async () => [] as unknown[]),
      addLink: jest.fn(async () => null),
      update: jest.fn(async () => null),
      delete: jest.fn(async () => undefined),
      create: jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => {
        const row = { id: opts?.id ?? 'file-created', ...data };
        created.push(row);
        return row;
      }),
    },
    // Links the dedupe can find by id: `existing-link` lives in Quilltap
    // Uploads, `lantern-link` in another store.
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => {
        if (id === 'existing-link') return { id, mountPointId: 'mock-uploads-mount', relativePath: 'chat/kettle.webp' };
        if (id === 'lantern-link') return { id, mountPointId: 'lantern-mount', relativePath: 'images/kettle.webp' };
        return null;
      }),
      findByIdsWithContent: jest.fn(async () => [] as unknown[]),
      findByFileId: jest.fn(async (contentId: string) =>
        contentId === 'existing-content'
          ? [{ id: 'existing-link', mountPointId: 'mock-uploads-mount', relativePath: 'chat/kettle.webp' }]
          : []),
    },
    docMountBlobs: {
      findById: jest.fn(async (blobId: string) =>
        blobId === 'existing-blob' ? { id: blobId, fileId: 'existing-content' } : null),
    },
    // A reused upload's link gains the chat as a subject (refactor 4.17 Phase 7).
    docMountLinkMeta: {
      addSubjects: jest.fn(async () => 0),
    },
  };
  return { repos, created };
}

/** The bridge, stubbed the way the real one behaves: it hashes what it stores. */
function bridgeHashesWhatItStores() {
  jest.mocked(writeUserUploadToMountStore).mockImplementation(async (input: any) => ({
    storageKey: 'mount-blob:mock-uploads-mount:mock-blob-id',
    mountPointId: 'mock-uploads-mount',
    blobId: 'mock-blob-id',
    relativePath: `chat/${input.filename}`,
    storedMimeType: input.contentType,
    sizeBytes: input.content.length,
    sha256: sha(input.content),
    linkId: 'mock-link-id',
  }));
}

describe('Bug 117 — files.sha256 names the stored bytes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
    jest.mocked(autoDescribeChatImageAttachment).mockResolvedValue({
      describedFileEntry: false,
      linksUpdated: 0,
      description: null,
    });
  });

  it('records the transcoded hash, not the input PNG hash', async () => {
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(created).toHaveLength(1);
    const row = created[0];

    // What actually reached the bridge is WebP, and that is what the row names.
    const storedBytes = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0].content as Buffer;
    expect(row.mimeType).toBe('image/webp');
    expect(row.sha256).toBe(sha(storedBytes));
    expect(row.size).toBe(storedBytes.length);

    // Pre-fix this row carried the PNG's hash — bytes that exist nowhere.
    expect(row.sha256).not.toBe(sha(png));
    expect('sha256' in result && result.sha256).toBe(sha(storedBytes));
  });

  it('hands the chat id to the image auto-describe, so the chat\'s Concierge state governs the vision fallback (#381)', async () => {
    const png = await makePng();
    const { repos } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(autoDescribeChatImageAttachment).toHaveBeenCalledTimes(1);
    expect(jest.mocked(autoDescribeChatImageAttachment).mock.calls[0][0]).toMatchObject({
      userId: USER_ID,
      chatId: CHAT_ID,
    });
  });

  it('leaves an already-WebP upload alone, so the correct rows stay correct', async () => {
    // The 121 rows that always joined cleanly were the ones nothing converted.
    const webp = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .webp()
      .toBuffer();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(webp, 'lamp.webp', 'image/webp'), CHAT_ID, USER_ID);

    expect(created[0].sha256).toBe(sha(webp));
    expect(created[0].mimeType).toBe('image/webp');
  });

  it('leaves a non-image upload alone', async () => {
    const pdf = Buffer.from('%PDF-1.4\nnot really a pdf\n', 'utf-8');
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(pdf, 'ledger.pdf', 'application/pdf'), CHAT_ID, USER_ID);

    expect(created[0].sha256).toBe(sha(pdf));
    expect(created[0].mimeType).toBe('application/pdf');
  });

  it('still detects a re-upload of the same source file as a duplicate', async () => {
    // Dedup compares stored-bytes hashes on both sides now. It has to keep
    // working: the whole reason `files.sha256` was left as the input hash was
    // that dedup was thought to depend on it.
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);
    const storedSha = created[0].sha256 as string;

    // Second upload of the same source file: the repository now holds a row
    // under the stored hash, and the lookup must find it.
    const existing = {
      id: 'existing-file',
      mountLinkId: 'existing-link',
      storageKey: 'mount-blob:mock-uploads-mount:existing-blob',
      originalFilename: 'kettle.png',
      mimeType: 'image/webp',
      size: 1,
      sha256: storedSha,
      linkedTo: [CHAT_ID],
      width: null,
      height: null,
    };
    repos.files.findBySha256.mockResolvedValue([existing]);

    const second = await uploadChatFile(
      fileFrom(png, 'kettle.png', 'image/png'),
      CHAT_ID,
      USER_ID
    );

    expect(repos.files.findBySha256).toHaveBeenLastCalledWith(storedSha);
    // The duplicate is answered with the existing upload's link, not its row id.
    expect('id' in second && second.id).toBe('existing-link');
    // No second row was written.
    expect(created).toHaveLength(1);
    // The reused link is filed for this chat too (refactor 4.17 Phase 7).
    expect(repos.docMountLinkMeta.addSubjects).toHaveBeenCalledWith('existing-link', [CHAT_ID]);
  });
});

describe('Chat uploads are referenced by their link (refactor 4.17, S7.P3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
  });

  it('returns the bridge\'s link id and records it on the row', async () => {
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(created[0].mountLinkId).toBe('mock-link-id');
    expect('id' in result && result.id).toBe('mock-link-id');
    expect('filepath' in result && result.filepath).toBe('/api/v1/files/mock-link-id');
    // The row's own id is not what the chat is handed.
    expect('id' in result && result.id).not.toBe(created[0].id);
  });

  it('does not reuse an earlier row whose link lives outside Quilltap Uploads', async () => {
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    repos.files.findBySha256.mockResolvedValue([{
      id: 'lantern-file',
      mountLinkId: 'lantern-link',
      storageKey: 'mount-blob:lantern-mount:lantern-blob',
      originalFilename: 'kettle.png',
      mimeType: 'image/webp',
      size: 1,
      sha256: 'whatever',
      linkedTo: [],
    }]);

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(created).toHaveLength(1);
    expect('id' in result && result.id).toBe('mock-link-id');
  });
});

describe('A new chat upload writes its meta beside its link (refactor 4.17 Phase 7)', () => {
  const INHERITED_TAG = '33333333-3333-4333-8333-333333333333';

  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
    jest.mocked(autoDescribeChatImageAttachment).mockResolvedValue({
      describedFileEntry: false,
      linksUpdated: 0,
      description: null,
    });
  });

  it('passes the bridge the row\'s category, UPLOADED source and inherited tags, and the chat as subject', async () => {
    jest.mocked(getInheritedTags).mockResolvedValueOnce([INHERITED_TAG]);
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1);
    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as {
      meta?: Record<string, unknown>;
      subjects?: string[];
    };
    expect(input.meta).toEqual(expect.objectContaining({
      category: 'IMAGE',
      source: 'UPLOADED',
      generationPrompt: null,
      generationModel: null,
      tags: [INHERITED_TAG],
    }));
    expect(input.subjects).toEqual([CHAT_ID]);
    // The row and its link agree.
    expect(created[0].category).toBe(input.meta!.category);
    expect(created[0].tags).toEqual([INHERITED_TAG]);
    expect(created[0].linkedTo).toEqual(input.subjects);
    // A new upload's subjects go with the write, not as a later edit.
    expect(repos.docMountLinkMeta.addSubjects).not.toHaveBeenCalled();
  });

  it('records a non-image upload\'s own category', async () => {
    const pdf = Buffer.from('%PDF-1.4\nnot really a pdf\n', 'utf-8');
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(pdf, 'ledger.pdf', 'application/pdf'), CHAT_ID, USER_ID);

    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as { meta?: Record<string, unknown> };
    expect(input.meta).toEqual(expect.objectContaining({ category: created[0].category, source: 'UPLOADED' }));
    expect(input.meta!.category).not.toBe('IMAGE');
  });
});
