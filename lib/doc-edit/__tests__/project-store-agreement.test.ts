/**
 * "Which store is the project's" has one answer (#425): `resolveProjectStore`
 * in `lib/mount-index/reach.ts`. The doc tools' `project` scope and the upload
 * bridge both ask it, so:
 *
 *   - a project whose official store is disabled is refused with a message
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
      findEnabled: jest.fn().mockResolvedValue(opts.stores.filter((s) => s.enabled)),
    },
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

describe('a project whose official store is disabled', () => {
  beforeEach(() => mockWorld({ stores: [databaseStore({ enabled: false })], officialMountPointId: 'mp-db' }));

  it('refuses doc_write_file scope: project, naming the store, and writes nothing under files/', async () => {
    await expect(
      handleWriteFile({ scope: 'project', path: 'Drafts/chapter.md', content: 'new prose' } as never, context),
    ).rejects.toMatchObject({
      name: 'PathResolutionError',
      code: 'ACCESS_DENIED',
      message: expect.stringContaining('"Project Files: Novel" is disabled'),
    });

    expect(await filesUnder(path.join(dataDir, 'files'))).toEqual([path.join(PROJECT_ID, 'old.md')]);
  });

  it('refuses doc_list_files scope: project the same way, and never lists the legacy directory', async () => {
    await expect(handleListFiles({ scope: 'project' } as never, context)).rejects.toThrow('"Project Files: Novel" is disabled');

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
    ).rejects.toThrow('"Project Files: Novel" is disabled');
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
