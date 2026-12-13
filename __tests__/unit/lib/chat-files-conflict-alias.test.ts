/**
 * @jest-environment node
 *
 * A project chat upload that collides with a file the project already holds
 * (refactor 4.17 Phase 8 part 2): what counts is a file filed in the project's
 * own store (a live link with meta there) or an older `files` row with the
 * project's id; the conflict answers with the file's link id; "skip" files the
 * existing file for the chat (its link's subjects), "replace" removes it
 * where it is (as the row and its bytes went before; nothing that used it is
 * rewritten), "keepBoth" picks a name free among both.
 *
 * #599: the id the client was handed is a link id; a row written before 4.17
 * records no link, so it is matched through its link's alias.
 */

import { uploadChatFile } from '@/lib/chat-files';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { deleteFile } from '@/lib/mount-index/file-ops';

jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn().mockResolvedValue({ linksUpdated: 0, description: null }),
}));
jest.mock('@/lib/projects/project-file-stats', () => ({
  projectOwnStoreId: jest.fn(async () => 'project-store'),
}));
jest.mock('@/lib/mount-index/file-ops', () => ({
  deleteFile: jest.fn(async () => ({ deleted: true })),
}));

const USER_ID = '11111111-1111-1111-1111-111111111111';
const CHAT_ID = '22222222-2222-2222-2222-222222222222';
const PROJECT_ID = '33333333-3333-3333-3333-333333333333';
const LEGACY_ROW_ID = '44444444-4444-4444-4444-444444444444';
const ALIAS_LINK_ID = '55555555-5555-4555-8555-555555555555';
const STORE_LINK_ID = '66666666-6666-4666-8666-666666666666';

const CONTENT = 'ledger lines';
// sha256('ledger lines')
const CONTENT_SHA = require('crypto').createHash('sha256').update(CONTENT).digest('hex') as string;

const LEGACY_ROW = {
  id: LEGACY_ROW_ID,
  mountLinkId: null,
  projectId: PROJECT_ID,
  originalFilename: 'ledger.txt',
  mimeType: 'text/plain',
  size: 12,
  sha256: 'sha-old',
  storageKey: 'mount-blob:mp-1:blob-old',
  linkedTo: [],
  createdAt: '2026-01-01T00:00:00.000Z',
};

function link(id: string, mountPointId: string, name: string, sha256: string) {
  return {
    id,
    mountPointId,
    relativePath: `chat/${name}`,
    fileName: name,
    originalFileName: name,
    originalMimeType: 'text/plain',
    sha256,
    fileSizeBytes: 12,
    fileType: 'text',
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

function meta(linkId: string) {
  return { linkId, category: 'ATTACHMENT', source: 'UPLOADED', tags: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
}

/**
 * `storeLinks` are the links with meta in the project's store; `aliasLink`
 * is the link the legacy row's alias names; `rows` are the project's rows.
 */
function stubRepos(opts: { storeLinks?: ReturnType<typeof link>[]; rows?: unknown[]; aliasLink?: ReturnType<typeof link> | null } = {}) {
  const storeLinks = opts.storeLinks ?? [];
  const aliasLink = opts.aliasLink === undefined ? link(ALIAS_LINK_ID, 'project-store', 'ledger.txt', 'sha-old') : opts.aliasLink;
  const allLinks = [...storeLinks, ...(aliasLink ? [aliasLink] : [])];
  const repos = {
    files: {
      findBySha256: jest.fn(async () => [] as unknown[]),
      findByProjectId: jest.fn(async () => opts.rows ?? [LEGACY_ROW]),
      findById: jest.fn(async (id: string) => (id === LEGACY_ROW_ID ? LEGACY_ROW : null)),
      findByMountLinkId: jest.fn(async () => null),
      // Matches a row's own id or its recorded link: the alias link misses.
      findByIdOrMountLinkId: jest.fn(async (id: string) => (id === LEGACY_ROW_ID ? LEGACY_ROW : null)),
      addLink: jest.fn(async () => null),
      update: jest.fn(async () => null),
      delete: jest.fn(async () => true),
      create: jest.fn(async (data: Record<string, unknown>, o?: { id?: string }) => ({ id: o?.id ?? 'file-created', ...data })),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === ALIAS_LINK_ID ? [LEGACY_ROW_ID] : [])),
      findLinkIdByLegacyFileId: jest.fn(async (fileId: string) => (fileId === LEGACY_ROW_ID && aliasLink ? ALIAS_LINK_ID : null)),
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) =>
        new Map(ids.includes(LEGACY_ROW_ID) && aliasLink ? [[LEGACY_ROW_ID, ALIAS_LINK_ID]] : [])),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => allLinks.find((l) => l.id === id) ?? null),
      findByIdsWithContent: jest.fn(async (ids: string[]) => allLinks.filter((l) => ids.includes(l.id))),
      findBySha256: jest.fn(async (sha: string) => allLinks.filter((l) => l.sha256 === sha)),
      findByFileId: jest.fn(async () => [] as unknown[]),
    },
    docMountBlobs: { findById: jest.fn(async () => null) },
    docMountLinkMeta: {
      // Every listed link carries meta (the alias link too: the backfill gave it the row's).
      findInMountPoints: jest.fn(async () => storeLinks.map((l) => ({ mountPointId: 'project-store', meta: meta(l.id) }))),
      findByLinkIds: jest.fn(async (ids: readonly string[]) => new Map(ids.filter((id) => allLinks.some((l) => l.id === id)).map((id) => [id, meta(id)]))),
      addSubjects: jest.fn(async () => 1),
    },
  };
  return repos;
}

const upload = (name = 'ledger.txt') => new File([new TextEncoder().encode(CONTENT)], name, { type: 'text/plain' });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(fileStorageManager.uploadFile).mockImplementation(async (input: any) => ({
    storageKey: 'mount-blob:project-store:blob-new',
    storedMimeType: input.contentType,
    sizeBytes: input.content.length,
    sha256: 'sha-new',
    linkId: 'link-new',
  }) as never);
});

describe('chat upload conflict resolved by an alias link id (#599)', () => {
  it('skip files the existing pre-4.17 file (its alias link) for the chat, writing nothing', async () => {
    const repos = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'skip',
      conflictingFileId: ALIAS_LINK_ID,
    });

    expect(repos.docMountLinkMeta.addSubjects).toHaveBeenCalledWith(ALIAS_LINK_ID, [CHAT_ID]);
    expect('id' in result && result.id).toBe(ALIAS_LINK_ID);
    expect(repos.files.addLink).not.toHaveBeenCalled();
    expect(repos.files.create).not.toHaveBeenCalled();
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled();
  });

  it('replace removes that file where it is with its older row, then stores the new one, with no row', async () => {
    const repos = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'replace',
      conflictingFileId: ALIAS_LINK_ID,
    });

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith({ mountPointId: 'project-store', relativePath: 'chat/ledger.txt' });
    expect(fileStorageManager.deleteFile).not.toHaveBeenCalled();
    // The row its alias names goes with the link, as the row went before.
    expect(repos.files.delete).toHaveBeenCalledWith(LEGACY_ROW_ID);
    expect(repos.files.delete).toHaveBeenCalledTimes(1);
    expect(repos.files.create).not.toHaveBeenCalled();
    expect('id' in result && result.id).toBe('link-new');
  });

  it('replace of an older row no link holds deletes only that row', async () => {
    const repos = stubRepos({ aliasLink: null });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'replace',
      conflictingFileId: LEGACY_ROW_ID,
    });

    expect(deleteFile).not.toHaveBeenCalled();
    expect(repos.files.delete).toHaveBeenCalledWith(LEGACY_ROW_ID);
  });
});

describe('what a project upload conflicts with (refactor 4.17 Phase 8 part 2)', () => {
  it('the same bytes filed in the project\'s own store are a content conflict, answered by the link', async () => {
    const stored = link(STORE_LINK_ID, 'project-store', 'other.txt', CONTENT_SHA);
    const repos = stubRepos({ storeLinks: [stored], rows: [] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect(result).toMatchObject({
      duplicate: true,
      conflictType: 'content',
      existingFile: { id: STORE_LINK_ID, filename: 'other.txt', sha256: CONTENT_SHA },
    });
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled();
  });

  it('an older row with the project\'s id and the same bytes is still a content conflict', async () => {
    const repos = stubRepos({ rows: [{ ...LEGACY_ROW, originalFilename: 'old.txt', sha256: CONTENT_SHA }], aliasLink: null });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect(result).toMatchObject({ duplicate: true, conflictType: 'content', existingFile: { id: LEGACY_ROW_ID, filename: 'old.txt' } });
  });

  it('a same-named file in the store is a filename conflict; both is both', async () => {
    const named = link(STORE_LINK_ID, 'project-store', 'ledger.txt', 'sha-other');
    const repos = stubRepos({ storeLinks: [named], rows: [] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    expect(await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID }))
      .toMatchObject({ duplicate: true, conflictType: 'filename', existingFile: { id: STORE_LINK_ID } });

    const both = link(STORE_LINK_ID, 'project-store', 'ledger.txt', CONTENT_SHA);
    jest.mocked(getRepositories).mockReturnValue(stubRepos({ storeLinks: [both], rows: [] }) as never);
    expect(await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID }))
      .toMatchObject({ duplicate: true, conflictType: 'both' });
  });

  it('the same bytes in another store are no conflict: the upload is stored, with no row', async () => {
    const elsewhere = link(STORE_LINK_ID, 'some-other-store', 'ledger.txt', CONTENT_SHA);
    const repos = stubRepos({ rows: [], aliasLink: elsewhere });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload('fresh.txt'), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect('id' in result && result.id).toBe('link-new');
    expect(repos.files.create).not.toHaveBeenCalled();
  });

  it('keepBoth picks a name free among the store\'s files and the older rows', async () => {
    const named = link(STORE_LINK_ID, 'project-store', 'ledger (1).txt', 'sha-x');
    const repos = stubRepos({ storeLinks: [named], rows: [{ ...LEGACY_ROW, originalFilename: 'ledger.txt' }], aliasLink: null });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID, resolution: 'keepBoth' });

    expect(jest.mocked(fileStorageManager.uploadFile).mock.calls[0][0]).toMatchObject({ filename: 'ledger (2).txt' });
  });
});
