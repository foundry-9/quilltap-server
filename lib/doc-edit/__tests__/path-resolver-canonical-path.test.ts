/**
 * One spelling per document: `resolveDocEditPath` canonicalises a path before
 * anything looks a document up by it, so the per-document policy gates, the
 * Librarian's read-policy check and the store's own readers and writers all
 * name a document by the same string.
 *
 * Built like its siblings (`own-vault-core-guard.test.ts`): the real resolver,
 * the real gates and the real tool handlers, with the repositories, the
 * document core and the Librarian's writer mocked.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { resolveDocEditPath, canonicaliseDocEditPath, PathResolutionError } from '../path-resolver';
import { handleReadFile, handleWriteFile, handleStrReplace } from '@/lib/tools/handlers/doc-edit/text-handlers';
import {
  handleDeleteFile,
  handleDeleteFolder,
  handleMoveFile,
  handleMoveFolder,
} from '@/lib/tools/handlers/doc-edit/file-management-handlers';
import { handleReadBlob } from '@/lib/tools/handlers/doc-edit/blob-handlers';
import { buildReadResolutionContext } from '@/lib/tools/handlers/doc-edit/shared';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import {
  readDocument,
  writeDocument,
  deleteDocument,
  renameDocument,
  openDocumentsBeforeMove,
  sweepChatDocumentsAfterMove,
  sweepChatDocumentsAfterFolderMove,
} from '@/lib/documents/core';
import { deleteDatabaseFolder, moveDatabaseFolder } from '@/lib/mount-index/database-store';
import { documentHiddenFromCharacters } from '@/lib/services/librarian-notifications/writer';
import { enabledStores } from '../../../__tests__/helpers/enabled-stores';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  listDatabaseFiles: jest.fn(),
  listDatabaseBlobTexts: jest.fn(),
  readDatabaseDocument: jest.fn(),
  writeDatabaseDocument: jest.fn(),
  databaseDocumentExists: jest.fn(),
  createDatabaseFolder: jest.fn(),
  deleteDatabaseFolder: jest.fn(),
  moveDatabaseFolder: jest.fn(),
}));

jest.mock('@/lib/documents/core', () => ({
  readDocument: jest.fn(),
  writeDocument: jest.fn(),
  statDocument: jest.fn(),
  pathTaken: jest.fn(),
  uploadedFileAt: jest.fn(),
  assertMissingNotUnreachable: jest.fn(),
  renameDocument: jest.fn(),
  deleteDocument: jest.fn(),
  openDocumentsBeforeMove: jest.fn(),
  sweepChatDocumentsAfterMove: jest.fn(),
  sweepChatDocumentsAfterFolderMove: jest.fn(),
  sweepChatDocumentsAfterDelete: jest.fn(async () => []),
}));

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianWriteAnnouncement: jest.fn(),
  postLibrarianDeleteAnnouncement: jest.fn(),
  postLibrarianFolderCreatedAnnouncement: jest.fn(),
  postLibrarianFolderDeletedAnnouncement: jest.fn(),
  postLibrarianMoveAnnouncement: jest.fn(),
  postLibrarianCopyAnnouncement: jest.fn(),
  postLibrarianBlobWriteAnnouncement: jest.fn(),
  contentHiddenFromCharacters: jest.fn(),
  documentHiddenFromCharacters: jest.fn(),
}));

const ACTING = 'char-amy';
const STORE = {
  id: 'mp-papers',
  name: 'Estate Papers',
  enabled: true,
  mountType: 'database',
  storeType: 'documents',
  basePath: '',
};

/** The policy rows the store's index holds, under the store's own spelling. */
const LINKS = [
  { id: 'l-private', fileId: 'f-private', relativePath: 'Ledgers/private.md', allowCharacterRead: false, allowCharacterWrite: false },
  { id: 'l-sealed', fileId: 'f-sealed', relativePath: 'Ledgers/sealed.md', allowCharacterRead: true, allowCharacterWrite: false },
  { id: 'l-open', fileId: 'f-open', relativePath: 'Ledgers/open.md', allowCharacterRead: true, allowCharacterWrite: true },
  { id: 'l-title', fileId: 'f-title', relativePath: 'Vault/Deeds/title.md', allowCharacterRead: true, allowCharacterWrite: false },
];

/** The other ways to spell a path the store reads as `dir/name`. */
function spellings(dir: string, name: string): Array<[string, string]> {
  return [
    ['a leading ./', `./${dir}/${name}`],
    ['a doubled separator', `${dir}//${name}`],
    ['a backslash separator', `${dir}\\${name}`],
    ['a trailing separator', `${dir}/${name}/`],
    ['a leading .\\', `.\\${dir}\\${name}`],
    ['a doubled backslash', `${dir}\\\\${name}`],
    ['a . segment between backslashes', `${dir}\\.\\${name}`],
  ];
}

const characterContext = { chatId: 'chat-1', userId: 'u1', projectId: 'proj-1', characterId: ACTING };
const operatorContext = { chatId: 'chat-1', userId: 'u1', projectId: 'proj-1', operatorOverride: true };

/** A link lookup the way the index answers it: by the exact string, ASCII case folded. */
const findLink = jest.fn(async (_mountPointId: string, relativePath: string) =>
  LINKS.find((l) => l.relativePath.toLowerCase() === relativePath.toLowerCase()) ?? null,
);
const findBlob = jest.fn(async (_mountPointId: string, _relativePath: string) => null);

function mockWorld() {
  jest.mocked(getGeneralMountPointId).mockResolvedValue(null);
  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findById: jest.fn().mockResolvedValue({ id: ACTING, name: 'Amy', systemTransparency: true }),
      findByIdRaw: jest.fn().mockResolvedValue({ id: ACTING, characterDocumentMountPointId: null }),
      findByStorePointerRaw: jest.fn().mockResolvedValue(null),
    },
    groupCharacterMembers: { findByCharacterId: jest.fn().mockResolvedValue([]) },
    groups: {
      findByIdRaw: jest.fn().mockResolvedValue(null),
      findByStorePointerRaw: jest.fn().mockResolvedValue(null),
    },
    groupDocMountLinks: { findByGroupId: jest.fn().mockResolvedValue([]) },
    projectDocMountLinks: {
      findByProjectId: jest.fn().mockResolvedValue([{ mountPointId: STORE.id }]),
    },
    projects: {
      findById: jest.fn().mockResolvedValue({ id: 'proj-1', officialMountPointId: STORE.id }),
      findByIdRaw: jest.fn().mockResolvedValue({ id: 'proj-1', officialMountPointId: STORE.id }),
      canCharacterParticipate: jest.fn().mockResolvedValue(true),
      findByStorePointerRaw: jest.fn().mockResolvedValue(null),
    },
    docMountPoints: {
      findById: jest.fn().mockImplementation(async (id: string) => (id === STORE.id ? STORE : null)),
      ...enabledStores(jest.fn().mockResolvedValue([STORE])),
      countByName: jest.fn().mockResolvedValue(1),
    },
    docMountFileLinks: {
      findByMountPointId: jest.fn().mockResolvedValue(LINKS),
      findByMountPointAndPath: findLink,
    },
    docMountBlobs: { findByMountPointAndPath: findBlob },
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: 'chat-1',
        allowCrossCharacterVaultReads: false,
        participants: [{ characterId: ACTING, status: 'active' }],
      }),
    },
  } as never);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWorld();
  jest.mocked(readDocument).mockResolvedValue({ content: 'the sum is due', mtime: 1, size: 14, source: 'document' });
  jest.mocked(writeDocument).mockResolvedValue({ mtime: 2 });
  jest.mocked(deleteDocument).mockResolvedValue('deleted');
  jest.mocked(documentHiddenFromCharacters).mockResolvedValue(false);
});

describe('canonicaliseDocEditPath', () => {
  it.each(spellings('Ledgers', 'open.md'))('folds %s to the store\'s spelling', (_what, typed) => {
    expect(canonicaliseDocEditPath(typed)).toBe('Ledgers/open.md');
  });

  it.each([
    ...spellings('Ledgers', 'open.md').map(([, typed]) => typed),
    'Ledgers/open.md', '', '.', './', '.\\', 'a/./b/', 'Notes\\',
  ])('gives %j a form the store\'s own rule leaves unchanged', (typed) => {
    const canonical = canonicaliseDocEditPath(typed);
    expect(normaliseRelativePath(canonical, { allowRoot: true })).toBe(canonical);
  });

  it('leaves a canonical path as it is, case included', () => {
    expect(canonicaliseDocEditPath('Ledgers/Open.MD')).toBe('Ledgers/Open.MD');
  });

  it.each(['', '.', './'])('reads %j as the store root', (typed) => {
    expect(canonicaliseDocEditPath(typed)).toBe('');
  });

  it('refuses the store root where a file is meant', () => {
    expect(() => canonicaliseDocEditPath('./', { allowRoot: false })).toThrow(PathResolutionError);
  });

  it.each(['../x.md', 'a/../x.md', 'a\\..\\x.md', 'a/..'])('refuses the traversal segment in %j', (typed) => {
    expect(() => canonicaliseDocEditPath(typed)).toThrow(
      expect.objectContaining({ code: 'TRAVERSAL_ATTEMPT' }),
    );
  });

  it.each(['/etc/hosts', '\\etc\\hosts', '//x.md'])('refuses the absolute path %j rather than re-rooting it', (typed) => {
    expect(() => canonicaliseDocEditPath(typed)).toThrow(expect.objectContaining({ code: 'INVALID_PATH' }));
  });

  it('refuses a path that is not a string', () => {
    expect(() => canonicaliseDocEditPath(undefined as never)).toThrow(expect.objectContaining({ code: 'INVALID_PATH' }));
  });
});

describe('resolveDocEditPath returns the canonical path', () => {
  it.each(spellings('Ledgers', 'open.md'))('in a document store, for %s', async (_what, typed) => {
    const ctx = await buildReadResolutionContext({ mount_point: STORE.name }, characterContext);
    const resolved = await resolveDocEditPath('document_store', typed, ctx);
    expect(resolved).toMatchObject({ mountPointId: STORE.id, relativePath: 'Ledgers/open.md' });
  });

  it.each(spellings('Ledgers', 'open.md'))('in project scope, for %s', async (_what, typed) => {
    const resolved = await resolveDocEditPath('project', typed, { projectId: 'proj-1', characterId: ACTING });
    expect(resolved).toMatchObject({ scope: 'project', mountPointId: STORE.id, relativePath: 'Ledgers/open.md' });
  });

  it('for a qtap:// address, through the same route', async () => {
    const result = await handleReadFile(
      { uri: 'qtap://Estate%20Papers/.%2FLedgers//open.md' } as never,
      characterContext,
    );
    expect(result.success).toBe(true);
    expect(jest.mocked(readDocument).mock.calls[0][0]).toMatchObject({ relativePath: 'Ledgers/open.md' });
  });
});

describe('a store that reads a folder: the disk has its own spelling', () => {
  // The index holds a file under the name the disk gives it and compares
  // names folding ASCII only. A disk that ignores case opens `CAFÉ.md` as the
  // file stored `Café.md`, so the resolver reports the stored spelling beside
  // the typed one, for the policy gates to ask about.
  const os = jest.requireActual('os') as typeof import('os');
  const fsp = jest.requireActual('fs/promises') as typeof import('fs/promises');
  const nodePath = jest.requireActual('path') as typeof import('path');
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'qt-disk-spelling-')));
    await fsp.mkdir(nodePath.join(dir, 'Menus'));
    await fsp.writeFile(nodePath.join(dir, 'Menus', 'Caf\u00e9.md'), 'closed on Mondays');
    STORE.mountType = 'filesystem';
    STORE.basePath = dir;
  });

  afterEach(async () => {
    STORE.mountType = 'database';
    STORE.basePath = '';
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('reports the stored spelling when the path was typed in another case', async () => {
    const diskFoldsCase = await fsp.access(nodePath.join(dir, 'MENUS', 'CAF\u00c9.md')).then(() => true, () => false);
    const ctx = await buildReadResolutionContext({ mount_point: STORE.name }, characterContext);

    const resolved = await resolveDocEditPath('document_store', 'MENUS/CAF\u00c9.md', ctx);

    // The path as typed is still the path: only the gates use the other one.
    expect(resolved.relativePath).toBe('MENUS/CAF\u00c9.md');
    if (diskFoldsCase) {
      expect(resolved.diskRelativePath).toBe('Menus/Caf\u00e9.md');
    } else {
      // A case-sensitive disk has no such file, so there is nothing to open.
      expect(resolved.diskRelativePath).toBeUndefined();
    }
  });

  it('reports nothing extra when the path is typed as stored', async () => {
    const ctx = await buildReadResolutionContext({ mount_point: STORE.name }, characterContext);

    const resolved = await resolveDocEditPath('document_store', 'Menus/Caf\u00e9.md', ctx);

    expect(resolved).toMatchObject({ relativePath: 'Menus/Caf\u00e9.md', mountType: 'filesystem' });
    expect(resolved.diskRelativePath).toBeUndefined();
  });

  it('reports nothing extra for a file that does not exist yet', async () => {
    const ctx = await buildReadResolutionContext({ mount_point: STORE.name }, characterContext);

    const resolved = await resolveDocEditPath('document_store', 'Menus/new.md', ctx);

    expect(resolved.diskRelativePath).toBeUndefined();
  });
});

describe('a character_read:false document is not found under any spelling', () => {
  it.each(spellings('Ledgers', 'private.md'))('doc_read_file, typed with %s', async (_what, typed) => {
    await expect(
      handleReadFile({ scope: 'document_store', mount_point: STORE.name, path: typed } as never, characterContext),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(readDocument).not.toHaveBeenCalled();
  });

  it('doc_read_file by qtap:// address', async () => {
    await expect(
      handleReadFile({ uri: 'qtap://Estate%20Papers/Ledgers/.%2Fprivate.md' } as never, characterContext),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(readDocument).not.toHaveBeenCalled();
  });
});

describe('a character_write:false document is read-only under any spelling', () => {
  it.each(spellings('Ledgers', 'sealed.md'))('doc_write_file, typed with %s', async (_what, typed) => {
    await expect(
      handleWriteFile(
        { scope: 'document_store', mount_point: STORE.name, path: typed, content: 'changed' } as never,
        characterContext,
      ),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(writeDocument).not.toHaveBeenCalled();
  });

  it.each(spellings('Ledgers', 'sealed.md'))('doc_delete_file, typed with %s', async (_what, typed) => {
    await expect(
      handleDeleteFile({ scope: 'document_store', mount_point: STORE.name, path: typed } as never, characterContext),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(deleteDocument).not.toHaveBeenCalled();
  });

  it.each(spellings('Ledgers', 'sealed.md'))('doc_str_replace, typed with %s', async (_what, typed) => {
    await expect(
      handleStrReplace(
        { scope: 'document_store', mount_point: STORE.name, path: typed, find: 'due', replace: 'paid' } as never,
        characterContext,
      ),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(writeDocument).not.toHaveBeenCalled();
  });

  it('an open document is still written, at the canonical path', async () => {
    const result = await handleWriteFile(
      { scope: 'document_store', mount_point: STORE.name, path: './Ledgers//open.md', content: 'changed' } as never,
      characterContext,
    );
    expect(result.success).toBe(true);
    expect(jest.mocked(writeDocument).mock.calls[0][0]).toMatchObject({ relativePath: 'Ledgers/open.md' });
  });
});

describe('the folder guard sees a protected document under any spelling of the folder', () => {
  it.each(spellings('Vault', 'Deeds'))('doc_delete_folder, typed with %s', async (_what, typed) => {
    await expect(
      handleDeleteFolder({ scope: 'document_store', mount_point: STORE.name, path: typed } as never, characterContext),
    ).resolves.toMatchObject({ success: false, error: expect.stringContaining('Folder is not empty') });
    expect(deleteDatabaseFolder).not.toHaveBeenCalled();
  });

  it.each(spellings('Vault', 'Deeds'))('doc_move_folder, typed with %s', async (_what, typed) => {
    await expect(
      handleMoveFolder(
        { scope: 'document_store', mount_point: STORE.name, path: typed, new_path: 'Elsewhere' } as never,
        characterContext,
      ),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(moveDatabaseFolder).not.toHaveBeenCalled();
  });

  it('the store root is a folder that holds every document', async () => {
    await expect(
      handleDeleteFolder({ scope: 'document_store', mount_point: STORE.name, path: '.' } as never, characterContext),
    ).resolves.toMatchObject({ success: false, error: expect.stringContaining('Folder is not empty') });
  });
});

describe('the Librarian\'s read-policy check is asked about the canonical path', () => {
  it('on an operator delete typed with another spelling', async () => {
    const result = await handleDeleteFile(
      { scope: 'document_store', mount_point: STORE.name, path: './Ledgers//private.md' } as never,
      operatorContext,
    );
    expect(result.success).toBe(true);
    expect(documentHiddenFromCharacters).toHaveBeenCalledWith(STORE.id, 'Ledgers/private.md');
  });
});

describe('open documents follow a move under the canonical paths', () => {
  it('doc_move_file sweeps chat_documents by the paths the store holds, not the paths as typed', async () => {
    const before = { ownPath: 'Ledgers/open.md', throughLinks: [] };
    jest.mocked(openDocumentsBeforeMove).mockResolvedValue(before);
    jest.mocked(renameDocument).mockResolvedValue({ ok: true });

    const result = await handleMoveFile(
      { scope: 'document_store', mount_point: STORE.name, path: './Ledgers//open.md', new_path: 'Ledgers\\moved.md' } as never,
      characterContext,
    );

    expect(result.success).toBe(true);
    expect(openDocumentsBeforeMove).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'Ledgers/open.md', mountPointId: STORE.id }),
      expect.anything(),
    );
    expect(sweepChatDocumentsAfterMove).toHaveBeenCalledWith(
      expect.objectContaining({ oldFilePath: 'Ledgers/open.md', newFilePath: 'Ledgers/moved.md', before }),
      expect.anything(),
    );
  });

  it('doc_move_folder sweeps chat_documents by the canonical folder paths', async () => {
    const result = await handleMoveFolder(
      { scope: 'document_store', mount_point: STORE.name, path: './Drafts/', new_path: 'Archive\\Drafts' } as never,
      characterContext,
    );

    expect(result.success).toBe(true);
    expect(moveDatabaseFolder).toHaveBeenCalledWith(STORE.id, 'Drafts', 'Archive/Drafts');
    expect(sweepChatDocumentsAfterFolderMove).toHaveBeenCalledWith(
      expect.objectContaining({ oldFolderPath: 'Drafts', newFolderPath: 'Archive/Drafts' }),
      expect.anything(),
    );
  });
});

describe('the blob tools look a blob up by the canonical path', () => {
  it.each(spellings('Ledgers', 'seal.webp'))('doc_read_blob, typed with %s', async (_what, typed) => {
    await handleReadBlob({ mount_point: STORE.name, path: typed } as never, characterContext);
    expect(findBlob).toHaveBeenCalledWith(STORE.id, 'Ledgers/seal.webp');
  });

  it.each(['../seal.webp', '/seal.webp', './'])('doc_read_blob refuses %j', async (typed) => {
    const result = await handleReadBlob({ mount_point: STORE.name, path: typed } as never, characterContext);
    expect(result.success).toBe(false);
    expect(findBlob).not.toHaveBeenCalled();
  });
});
