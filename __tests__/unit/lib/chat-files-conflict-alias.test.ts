/**
 * A project chat upload that collides with a file the project already holds
 * (refactor 4.17 Phase 8 part 2): what counts is a file filed in the project's
 * own store (a live link with meta there) or a link filed for the project by
 * subject (what an older `files` row's `projectId` named; refactor 4.17 Phase
 * 11 moved it onto the link); the conflict answers with the file's link id;
 * "skip" files the existing file for the chat (its link's subjects),
 * "replace" writes the upload onto it where it is, and it keeps its id (S8.P4),
 * "keepBoth" picks a name free among both.
 *
 * #599: the id the client was handed is a link id, the alias link of a file
 * stored before 4.17 included. A retired row id names nothing here.
 */

import { uploadChatFile } from '@/lib/chat-files';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { replaceStoredFile } from '@/lib/files/replace-stored-file';

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn());
jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn().mockResolvedValue({ linksUpdated: 0, description: null }),
}));
jest.mock('@/lib/projects/project-file-stats', () => ({
  projectOwnStoreId: jest.fn(async () => 'project-store'),
}));
jest.mock('@/lib/files/replace-stored-file', () => ({
  replaceStoredFile: jest.fn(),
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
 * is the link a pre-4.17 file's alias names (outside the store's listing);
 * `projectFiled` are the link ids filed for the project by subject.
 */
function stubRepos(opts: { storeLinks?: ReturnType<typeof link>[]; aliasLink?: ReturnType<typeof link> | null; projectFiled?: string[] } = {}) {
  const storeLinks = opts.storeLinks ?? [];
  const aliasLink = opts.aliasLink === undefined ? link(ALIAS_LINK_ID, 'project-store', 'ledger.txt', 'sha-old') : opts.aliasLink;
  const allLinks = [...storeLinks, ...(aliasLink ? [aliasLink] : [])];
  const projectFiled = opts.projectFiled ?? [];
  const repos = {
    docMountLinkAliases: {
      findLinkIdByLegacyFileId: jest.fn(async (fileId: string) => (fileId === LEGACY_ROW_ID && aliasLink ? ALIAS_LINK_ID : null)),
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
      findLinksBySubjects: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.includes(PROJECT_ID) && projectFiled.length > 0 ? [[PROJECT_ID, projectFiled]] : [])),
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
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled();
  });

  it('replace writes the upload onto that file, with the bytes as they came, and stores no second one', async () => {
    const repos = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(replaceStoredFile).mockResolvedValue({
      mountPointId: 'project-store', linkId: ALIAS_LINK_ID, relativePath: 'chat/ledger.txt',
      storedMimeType: 'text/plain', sizeBytes: 12, sha256: CONTENT_SHA, filename: 'ledger.txt', changed: true,
    });

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'replace',
      conflictingFileId: ALIAS_LINK_ID,
    });

    expect(replaceStoredFile).toHaveBeenCalledTimes(1);
    expect(replaceStoredFile).toHaveBeenCalledWith(ALIAS_LINK_ID, expect.objectContaining({
      content: Buffer.from(CONTENT), filename: 'ledger.txt', category: 'ATTACHMENT', addSubjects: [CHAT_ID],
    }));
    expect('id' in result && result.id).toBe(ALIAS_LINK_ID);
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled();
  });

  it('replace naming a retired row id replaces nothing (Phase 11: it names no link here)', async () => {
    const repos = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'replace',
      conflictingFileId: LEGACY_ROW_ID,
    });

    expect(replaceStoredFile).not.toHaveBeenCalled();
    expect('id' in result && result.id).toBe('link-new');
  });
});

describe('what a project upload conflicts with (refactor 4.17 Phase 8 part 2)', () => {
  it('the same bytes filed in the project\'s own store are a content conflict, answered by the link', async () => {
    const stored = link(STORE_LINK_ID, 'project-store', 'other.txt', CONTENT_SHA);
    const repos = stubRepos({ storeLinks: [stored] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect(result).toMatchObject({
      duplicate: true,
      conflictType: 'content',
      existingFile: { id: STORE_LINK_ID, filename: 'other.txt', sha256: CONTENT_SHA },
    });
    expect(fileStorageManager.uploadFile).not.toHaveBeenCalled();
  });

  it('a link outside the store filed for the project by subject, with the same bytes, is a content conflict', async () => {
    const filedElsewhere = link(ALIAS_LINK_ID, 'some-other-store', 'old.txt', CONTENT_SHA);
    const repos = stubRepos({ aliasLink: filedElsewhere, projectFiled: [ALIAS_LINK_ID] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect(repos.docMountLinkMeta.findLinksBySubjects).toHaveBeenCalledWith([PROJECT_ID]);
    expect(result).toMatchObject({ duplicate: true, conflictType: 'content', existingFile: { id: ALIAS_LINK_ID, filename: 'old.txt' } });
  });

  it('a file in the store that is also filed for the project by subject is one holding', async () => {
    const both = link(STORE_LINK_ID, 'project-store', 'ledger.txt', CONTENT_SHA);
    const repos = stubRepos({ storeLinks: [both], aliasLink: null, projectFiled: [STORE_LINK_ID] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect(result).toMatchObject({ duplicate: true, conflictType: 'both', existingFile: { id: STORE_LINK_ID } });
  });

  it('a same-named file in the store is a filename conflict; both is both', async () => {
    const named = link(STORE_LINK_ID, 'project-store', 'ledger.txt', 'sha-other');
    const repos = stubRepos({ storeLinks: [named] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    expect(await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID }))
      .toMatchObject({ duplicate: true, conflictType: 'filename', existingFile: { id: STORE_LINK_ID } });

    const both = link(STORE_LINK_ID, 'project-store', 'ledger.txt', CONTENT_SHA);
    jest.mocked(getRepositories).mockReturnValue(stubRepos({ storeLinks: [both] }) as never);
    expect(await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID }))
      .toMatchObject({ duplicate: true, conflictType: 'both' });
  });

  it('the same bytes in another store, not filed for the project, are no conflict: the upload is stored', async () => {
    const elsewhere = link(STORE_LINK_ID, 'some-other-store', 'ledger.txt', CONTENT_SHA);
    const repos = stubRepos({ aliasLink: elsewhere });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await uploadChatFile(upload('fresh.txt'), CHAT_ID, USER_ID, { projectId: PROJECT_ID });

    expect('id' in result && result.id).toBe('link-new');
  });

  it('keepBoth picks a name free among the store\'s files and those filed for the project', async () => {
    const named = link(STORE_LINK_ID, 'project-store', 'ledger (1).txt', 'sha-x');
    const filedElsewhere = link(ALIAS_LINK_ID, 'some-other-store', 'ledger.txt', 'sha-old');
    const repos = stubRepos({ storeLinks: [named], aliasLink: filedElsewhere, projectFiled: [ALIAS_LINK_ID] });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    await uploadChatFile(upload(), CHAT_ID, USER_ID, { projectId: PROJECT_ID, resolution: 'keepBoth' });

    expect(jest.mocked(fileStorageManager.uploadFile).mock.calls[0][0]).toMatchObject({ filename: 'ledger (2).txt' });
  });
});
