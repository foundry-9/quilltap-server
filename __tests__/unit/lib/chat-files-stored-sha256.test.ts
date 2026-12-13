/**
 * @jest-environment node
 *
 * Bug 117 — a chat upload must report the hash of the bytes that were
 * actually stored. From refactor 4.17 Phase 8 part 2 no `files` row is
 * written: the upload's record is its link and meta, and its answer reports
 * the stored bytes.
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

/** A live link the content lookup answers, with its store. */
function storedLink(id: string, mountPointId: string, sha256: string) {
  return {
    id,
    mountPointId,
    relativePath: `chat/${id}.webp`,
    fileName: `${id}.webp`,
    originalFileName: 'kettle.png',
    originalMimeType: 'image/png',
    sha256,
    fileSizeBytes: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

/**
 * Repositories stub. `files.create` records any row a writer would have
 * persisted; from Phase 8 part 2 there must be none. The content lookup
 * (`docMountFileLinks.findBySha256`) answers `links`, with meta for the ids
 * in `withMeta`.
 */
function stubRepos() {
  const created: Array<Record<string, unknown>> = [];
  const links: Array<ReturnType<typeof storedLink>> = [];
  const withMeta = new Set<string>();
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
    docMountFileLinks: {
      findBySha256: jest.fn(async (sha256: string) => links.filter((link) => link.sha256 === sha256)),
      findByIdWithContent: jest.fn(async () => null),
      findByIdsWithContent: jest.fn(async () => [] as unknown[]),
    },
    // A reused upload's link gains the chat as a subject.
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => withMeta.has(id)).map((id) => [id, { linkId: id, category: 'IMAGE', source: 'UPLOADED', tags: [] }]))),
      addSubjects: jest.fn(async () => 0),
    },
  };
  return { repos, created, links, withMeta };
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

describe('Bug 117 — a chat upload names the stored bytes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
    jest.mocked(autoDescribeChatImageAttachment).mockResolvedValue({
      linksUpdated: 0,
      description: null,
    });
  });

  it('records the transcoded hash, not the input PNG hash', async () => {
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    // No `files` row (refactor 4.17 Phase 8 part 2).
    expect(created).toHaveLength(0);
    expect(repos.files.create).not.toHaveBeenCalled();

    // What actually reached the bridge is WebP, and that is what the answer names.
    const storedBytes = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0].content as Buffer;
    if (!('sha256' in result)) throw new Error('expected an upload result');
    expect(result.mimeType).toBe('image/webp');
    expect(result.sha256).toBe(sha(storedBytes));
    expect(result.size).toBe(storedBytes.length);

    // Pre-fix the record carried the PNG's hash — bytes that exist nowhere.
    expect(result.sha256).not.toBe(sha(png));
  });

  it('hands the chat id to the image auto-describe, so the chat\'s Concierge state governs the vision fallback (#381)', async () => {
    const png = await makePng();
    const { repos } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(autoDescribeChatImageAttachment).toHaveBeenCalledTimes(1);
    expect(jest.mocked(autoDescribeChatImageAttachment).mock.calls[0][0]).toMatchObject({
      linkId: 'mock-link-id',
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
    const { repos } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(webp, 'lamp.webp', 'image/webp'), CHAT_ID, USER_ID);

    if (!('sha256' in result)) throw new Error('expected an upload result');
    expect(result.sha256).toBe(sha(webp));
    expect(result.mimeType).toBe('image/webp');
  });

  it('leaves a non-image upload alone', async () => {
    const pdf = Buffer.from('%PDF-1.4\nnot really a pdf\n', 'utf-8');
    const { repos } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(pdf, 'ledger.pdf', 'application/pdf'), CHAT_ID, USER_ID);

    if (!('sha256' in result)) throw new Error('expected an upload result');
    expect(result.sha256).toBe(sha(pdf));
    expect(result.mimeType).toBe('application/pdf');
  });

  it('still detects a re-upload of the same source file as a duplicate', async () => {
    // Dedup compares stored-bytes hashes on both sides: the content lookup
    // over the mount index (#659), keyed by the stored bytes' hash.
    const png = await makePng();
    const { repos, created, links, withMeta } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const first = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);
    if (!('sha256' in first)) throw new Error('expected an upload result');
    const storedSha = first.sha256;

    // Second upload of the same source file: Quilltap Uploads now holds a link
    // with meta under the stored hash, and the lookup must find it.
    links.push(storedLink('existing-link', 'mock-uploads-mount', storedSha));
    withMeta.add('existing-link');

    const second = await uploadChatFile(
      fileFrom(png, 'kettle.png', 'image/png'),
      CHAT_ID,
      USER_ID
    );

    expect(repos.docMountFileLinks.findBySha256).toHaveBeenLastCalledWith(storedSha);
    // The duplicate is answered with the existing upload's link.
    expect('id' in second && second.id).toBe('existing-link');
    // Nothing was written the second time, and no row ever.
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(0);
    // The reused link is filed for this chat too.
    expect(repos.docMountLinkMeta.addSubjects).toHaveBeenCalledWith('existing-link', [CHAT_ID]);
    // The old rows are not consulted for a project-less upload.
    expect(repos.files.findBySha256).not.toHaveBeenCalled();
  });

  it('does not reuse a link with the same bytes in Quilltap Uploads that has no meta (never a row before)', async () => {
    const png = await makePng();
    const { repos, links } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    const first = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);
    if (!('sha256' in first)) throw new Error('expected an upload result');
    links.push(storedLink('browser-upload', 'mock-uploads-mount', first.sha256));

    const second = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(2);
    expect('id' in second && second.id).toBe('mock-link-id');
    expect(repos.docMountLinkMeta.addSubjects).not.toHaveBeenCalled();
  });
});

describe('Chat uploads are referenced by their link (refactor 4.17, S7.P3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
  });

  it('returns the bridge\'s link id and writes no row', async () => {
    const png = await makePng();
    const { repos, created } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(created).toHaveLength(0);
    expect('id' in result && result.id).toBe('mock-link-id');
    expect('filepath' in result && result.filepath).toBe('/api/v1/files/mock-link-id');
  });

  it('does not reuse an earlier upload whose link lives outside Quilltap Uploads', async () => {
    const png = await makePng();
    const { repos, links, withMeta } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    const first = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);
    if (!('sha256' in first)) throw new Error('expected an upload result');
    links.push(storedLink('lantern-link', 'lantern-mount', first.sha256));
    withMeta.add('lantern-link');

    const result = await uploadChatFile(fileFrom(png, 'kettle.png', 'image/png'), CHAT_ID, USER_ID);

    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(2);
    expect('id' in result && result.id).toBe('mock-link-id');
  });
});

describe('A new chat upload writes its meta beside its link (refactor 4.17 Phase 7)', () => {
  const INHERITED_TAG = '33333333-3333-4333-8333-333333333333';

  beforeEach(() => {
    jest.clearAllMocks();
    bridgeHashesWhatItStores();
    jest.mocked(autoDescribeChatImageAttachment).mockResolvedValue({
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
    expect(created).toHaveLength(0);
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
    // A new upload's subjects go with the write, not as a later edit.
    expect(repos.docMountLinkMeta.addSubjects).not.toHaveBeenCalled();
  });

  it('records a non-image upload\'s own category', async () => {
    const pdf = Buffer.from('%PDF-1.4\nnot really a pdf\n', 'utf-8');
    const { repos } = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(fileFrom(pdf, 'ledger.pdf', 'application/pdf'), CHAT_ID, USER_ID);

    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as { meta?: Record<string, unknown> };
    expect(input.meta).toEqual(expect.objectContaining({ category: 'ATTACHMENT', source: 'UPLOADED' }));
  });
});
