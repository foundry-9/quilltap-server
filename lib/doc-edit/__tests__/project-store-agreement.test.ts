/**
 * "Which store is the project's" has one answer (#425): `resolveProjectStore`
 * in `lib/mount-index/reach.ts`. The doc tools' `project` scope and the upload
 * bridge both ask it, so:
 *
 *   - a project whose official store is frozen is read, and refused a write with a message
 *     that names the store, and nothing is written to the legacy
 *     `files/<projectId>/` directory, which no store indexes;
 *   - a project with a folder-backed official store and a linked
 *     database-backed store never has `doc_write_file` in one and an upload in
 *     the other.
 *
 * Runs the real handlers, path rules and bridge against real directories; only
 * the repositories and the store writers are mocked.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { handleGrep, handleListFiles, handleWriteFile } from '@/lib/tools/handlers/doc-edit/text-handlers';
import { handleDeleteFolder, handleMoveFolder } from '@/lib/tools/handlers/doc-edit/file-management-handlers';
import { resolveDocEditPath } from '@/lib/doc-edit/path-resolver';
import { renameDocument } from '@/lib/documents/core';
import { resolveProjectUploadTarget, writeProjectFileToMountStore } from '@/lib/file-storage/project-store-bridge';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { listDatabaseBlobTexts, listDatabaseFiles } from '@/lib/mount-index/database-store';
import { writeStoreBlob } from '@/lib/file-storage/store-blob';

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
}));

jest.mock('@/lib/file-storage/store-blob', () => ({ writeStoreBlob: jest.fn() }));

const ACTING = 'char-amy';
const PROJECT_ID = 'proj-1';

let tmp: string;
let dataDir: string;
let storeDir: string;
let legacyDir: string;
let savedDataDir: string | undefined;

type Store = { id: string; name: string; enabled: boolean; mountType: string; storeType: string; basePath: string };

const folderStore = (extra: Partial<Store> = {}): Store => ({
  id: 'mp-shelf',
  name: 'Shelf',
  enabled: true,
  mountType: 'filesystem',
  storeType: 'documents',
  basePath: storeDir,
  ...extra,
});
const databaseStore = (extra: Partial<Store> = {}): Store => ({
  id: 'mp-db',
  name: 'Project Files: Novel',
  enabled: true,
  mountType: 'database',
  storeType: 'documents',
  basePath: '',
  ...extra,
});

/** One arrangement: the stores linked to the project, and the one it names. */
function mockWorld(opts: { stores: Store[]; officialMountPointId: string | null }) {
  const project = { id: PROJECT_ID, name: 'Novel', officialMountPointId: opts.officialMountPointId };
  jest.mocked(getGeneralMountPointId).mockResolvedValue(null);
  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findById: jest.fn().mockResolvedValue({ id: ACTING, name: 'Amy', systemTransparency: true }),
      findByIdRaw: jest.fn().mockResolvedValue({ id: ACTING, characterDocumentMountPointId: null }),
    },
    groupCharacterMembers: { findByCharacterId: jest.fn().mockResolvedValue([]) },
    groups: { findByIdRaw: jest.fn().mockResolvedValue(null) },
    groupDocMountLinks: { findByGroupId: jest.fn().mockResolvedValue([]) },
    projectDocMountLinks: {
      findByProjectId: jest.fn().mockResolvedValue(opts.stores.map((s) => ({ mountPointId: s.id }))),
    },
    projects: {
      findById: jest.fn().mockResolvedValue(project),
      findByIdRaw: jest.fn().mockResolvedValue(project),
      canCharacterParticipate: jest.fn().mockResolvedValue(true),
    },
    docMountPoints: {
      findById: jest.fn().mockImplementation(async (id: string) => opts.stores.find((s) => s.id === id) ?? null),
      findReadable: jest.fn().mockResolvedValue(opts.stores),
    },
    docMountDocuments: { findByMountPointId: jest.fn().mockResolvedValue([]) },
    docMountFileLinks: {
      findByMountPointId: jest.fn().mockResolvedValue([]),
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    },
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: 'chat-1',
        allowCrossCharacterVaultReads: false,
        participants: [{ characterId: ACTING, status: 'active' }],
      }),
    },
  } as never);
}

const context = { chatId: 'chat-1', userId: 'u1', projectId: PROJECT_ID, characterId: ACTING };

/** Every file under a directory, relative to it. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  await walk(dir).catch(() => undefined);
  return out.sort();
}

beforeEach(async () => {
  jest.clearAllMocks();
  // <tmp>/instance/files/proj-1   — the legacy project directory, in no store
  // <tmp>/instance/mounts/shelf   — a folder-backed store
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-project-store-')));
  dataDir = path.join(tmp, 'instance');
  storeDir = path.join(dataDir, 'mounts', 'shelf');
  legacyDir = path.join(dataDir, 'files', PROJECT_ID);
  await fs.mkdir(storeDir, { recursive: true });
  await fs.mkdir(legacyDir, { recursive: true });
  await fs.writeFile(path.join(legacyDir, 'old.md'), 'a needle left behind by the cutover');

  savedDataDir = process.env.QUILLTAP_DATA_DIR;
  process.env.QUILLTAP_DATA_DIR = dataDir;
  jest.mocked(listDatabaseFiles).mockResolvedValue([] as never);
  jest.mocked(listDatabaseBlobTexts).mockResolvedValue([] as never);
  jest.mocked(writeStoreBlob).mockResolvedValue({ storageKey: 'mount-blob:mp-db:b-1', mountPointId: 'mp-db' } as never);
});

afterEach(async () => {
  if (savedDataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
  else process.env.QUILLTAP_DATA_DIR = savedDataDir;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('a project whose official store is frozen', () => {
  beforeEach(() => mockWorld({ stores: [databaseStore({ enabled: false })], officialMountPointId: 'mp-db' }));

  it('refuses doc_write_file scope: project, and writes nothing under files/', async () => {
    await expect(
      handleWriteFile({ scope: 'project', path: 'Drafts/chapter.md', content: 'new prose' } as never, context),
    ).rejects.toMatchObject({
      name: 'StoreShutError',
      message: expect.stringContaining('"Project Files: Novel": the store is frozen'),
    });

    expect(await filesUnder(path.join(dataDir, 'files'))).toEqual([path.join(PROJECT_ID, 'old.md')]);
  });

  it('lists the store with doc_list_files scope: project, and never the legacy directory', async () => {
    const own = await handleListFiles({ scope: 'project' } as never, context);
    expect(own.success).toBe(true);
    expect((own.result?.files ?? []).map((f) => f.path)).not.toContain('old.md');

    const everywhere = await handleListFiles({} as never, context);
    expect(everywhere.success).toBe(true);
    expect((everywhere.result?.files ?? []).map((f) => f.path)).not.toContain('old.md');
  });

  it('does not search the legacy directory with doc_grep', async () => {
    const result = await handleGrep({ query: 'needle' } as never, context);
    expect(result.success).toBe(true);
    expect(result.result?.total_matches).toBe(0);
  });

  it('refuses an upload, naming the store', async () => {
    await expect(
      writeProjectFileToMountStore({ projectId: PROJECT_ID, filename: 'scan.pdf', content: Buffer.from('x'), contentType: 'application/pdf' }),
    ).rejects.toThrow('"Project Files: Novel" is frozen');
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });
});

describe('a project with a folder-backed official store and a linked database store', () => {
  beforeEach(() => mockWorld({ stores: [databaseStore(), folderStore()], officialMountPointId: 'mp-shelf' }));

  it('sends doc_write_file scope: project to the official store', async () => {
    const resolved = await resolveDocEditPath('project', 'Drafts/chapter.md', { projectId: PROJECT_ID, characterId: ACTING });
    expect(resolved).toMatchObject({ scope: 'project', mountPointId: 'mp-shelf', mountType: 'filesystem' });
    expect(resolved.absolutePath.startsWith(storeDir)).toBe(true);
  });

  it('never sends an upload to the sibling: it is refused, naming the official store', async () => {
    await expect(resolveProjectUploadTarget(PROJECT_ID)).resolves.toEqual({
      ok: false,
      reason: expect.stringContaining('"Shelf" is a folder on disk'),
    });
    await expect(
      writeProjectFileToMountStore({ projectId: PROJECT_ID, filename: 'scan.pdf', content: Buffer.from('x'), contentType: 'application/pdf' }),
    ).rejects.toThrow('"Shelf"');
    expect(writeStoreBlob).not.toHaveBeenCalled();
  });
});

describe('a project with a database-backed official store and a second linked store', () => {
  beforeEach(() =>
    mockWorld({
      // The sibling carries the heal heuristic's name; the official one was renamed.
      stores: [databaseStore({ id: 'mp-sibling' }), databaseStore({ id: 'mp-own', name: 'Novel Bible' })],
      officialMountPointId: 'mp-own',
    }));

  it('sends an upload and a doc_write_file to the same store', async () => {
    const resolved = await resolveDocEditPath('project', 'Drafts/chapter.md', { projectId: PROJECT_ID, characterId: ACTING });
    await writeProjectFileToMountStore({ projectId: PROJECT_ID, filename: 'scan.pdf', content: Buffer.from('x'), contentType: 'application/pdf' });

    expect(resolved.mountPointId).toBe('mp-own');
    expect(writeStoreBlob).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: 'mp-own' }));
  });
});

describe('a project that names no official store', () => {
  beforeEach(() => mockWorld({ stores: [], officialMountPointId: null }));

  it('still reads its legacy directory', async () => {
    const listed = await handleListFiles({ scope: 'project' } as never, context);
    expect((listed.result?.files ?? []).map((f) => f.path)).toEqual(['old.md']);

    const found = await handleGrep({ query: 'needle' } as never, context);
    expect(found.result?.total_matches).toBe(1);
  });

  it('renames a file there by letter case only (#1109)', async () => {
    const at = (name: string) => resolveDocEditPath('project', name, { projectId: PROJECT_ID, characterId: ACTING });

    await expect(renameDocument(await at('old.md'), await at('Old.md'))).resolves.toEqual({ ok: true });

    expect(await fs.readdir(legacyDir)).toEqual(['Old.md']);
  });
});

/** The legacy directory is in no store, so the move and the delete on disk are all there is. */
(process.platform === 'win32' ? describe.skip : describe)('a folder in the legacy directory of a project', () => {
  beforeEach(() => mockWorld({ stores: [], officialMountPointId: null }));

  const inLegacy = (relativePath: string) => path.join(legacyDir, relativePath);
  const move = (from: string, to: string) => handleMoveFolder({ scope: 'project', path: from, new_path: to } as never, context);
  const remove = (relativePath: string) => handleDeleteFolder({ scope: 'project', path: relativePath } as never, context);
  const names = async (relativePath = '') => (await fs.readdir(inLegacy(relativePath))).sort();
  const taken = (to: string) => ({ success: false, error: expect.stringContaining(`Destination already exists: ${to}`) });

  beforeEach(async () => {
    await fs.mkdir(inLegacy('kept'));
    await fs.mkdir(inLegacy('drafts'));
    await fs.writeFile(inLegacy('kept/quay.md'), 'Lanterns.');
    await fs.symlink('../kept/quay.md', inLegacy('drafts/quay.md'));
  });

  it('is moved with its symbolic links still leading where they did (#1134)', async () => {
    expect(await move('drafts', 'archive/old/drafts')).toMatchObject({ success: true });
    expect(await fs.readlink(inLegacy('archive/old/drafts/quay.md'))).toBe('../../../kept/quay.md');
    expect(await fs.readFile(inLegacy('archive/old/drafts/quay.md'), 'utf-8')).toBe('Lanterns.');
    expect(await names()).toEqual(['archive', 'kept', 'old.md']);
  });

  it('is moved as the link when it is one, and the folder it leads to stays (#1137)', async () => {
    await fs.symlink('kept', inLegacy('alias'));
    expect(await move('alias', 'archive/alias')).toMatchObject({ success: true });
    expect(await fs.readlink(inLegacy('archive/alias'))).toBe('../kept');
    expect(await names('kept')).toEqual(['quay.md']);
    expect(await names()).toEqual(['archive', 'drafts', 'kept', 'old.md']);
  });

  it('is not moved onto anything, a broken link included (#1138), nor below a file or into itself', async () => {
    await fs.symlink('gone', inLegacy('broken'));
    await fs.mkdir(inLegacy('empty'));
    for (const to of ['broken', 'empty', 'kept', 'old.md']) expect(await move('drafts', to)).toMatchObject(taken(to));
    for (const to of ['old.md/drafts', 'drafts/deeper']) {
      const refused = await move('drafts', to);
      expect(refused).toMatchObject({ success: false });
      expect(refused.error).not.toContain(tmp);
    }
    expect(await fs.readlink(inLegacy('broken'))).toBe('gone');
    expect(await names()).toEqual(['broken', 'drafts', 'empty', 'kept', 'old.md']);
    expect(await names('drafts')).toEqual(['quay.md']);
  });

  it('is renamed by letter case only', async () => {
    expect(await move('drafts', 'Drafts')).toMatchObject({ success: true });
    expect(await names()).toEqual(['Drafts', 'kept', 'old.md']);
  });

  it('is deleted as the link when it is one', async () => {
    await fs.mkdir(inLegacy('hollow'));
    await fs.symlink('hollow', inLegacy('empty'));
    await fs.symlink('kept', inLegacy('alias'));
    for (const link of ['empty', 'alias']) expect(await remove(link)).toMatchObject({ success: true });
    expect(await names()).toEqual(['drafts', 'hollow', 'kept', 'old.md']);
    expect(await names('kept')).toEqual(['quay.md']);
  });
});
