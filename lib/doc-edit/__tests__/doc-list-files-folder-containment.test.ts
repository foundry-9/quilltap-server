/**
 * `doc_list_files` lists a folder of a store the caller can reach, and nothing
 * else: the `folder` argument is canonicalised like any other doc-tool path,
 * and a filesystem listing starts only inside its base directory — in the
 * Quilltap General store (the `general` scope), a project's files (its
 * filesystem store, or the legacy directory) and a filesystem-backed document
 * store alike. The legacy `files/_general/` directory is never listed (#402).
 *
 * Runs the real handler and path rules against real directories; only the
 * repositories and the database store are mocked.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { handleListFiles } from '@/lib/tools/handlers/doc-edit/text-handlers';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { listDatabaseFiles } from '@/lib/mount-index/database-store';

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

const ACTING = 'char-amy';
const PROJECT_ID = 'proj-1';

let tmp: string;
let dataDir: string;
let storeDir: string;
let savedDataDir: string | undefined;

const fsStore = () => ({
  id: 'mp-shelf',
  name: 'Shelf',
  enabled: true,
  mountType: 'filesystem',
  storeType: 'documents',
  basePath: storeDir,
});
const dbStore = { id: 'mp-db', name: 'Archive', enabled: true, mountType: 'database', storeType: 'documents', basePath: '' };

/**
 * The repositories for one arrangement of the project's stores: which stores
 * are linked to it, and which (if any) is its official store.
 */
function mockWorld(opts: {
  linked: Array<{ id: string }>;
  officialMountPointId: string | null;
  generalMountPointId?: string | null;
}) {
  const stores = [fsStore(), dbStore];
  jest.mocked(getGeneralMountPointId).mockResolvedValue(opts.generalMountPointId ?? null);
  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findById: jest.fn().mockResolvedValue({ id: ACTING, name: 'Amy', systemTransparency: true }),
      findByIdRaw: jest.fn().mockResolvedValue({ id: ACTING, characterDocumentMountPointId: null }),
    },
    groupCharacterMembers: { findByCharacterId: jest.fn().mockResolvedValue([]) },
    groups: { findByIdRaw: jest.fn().mockResolvedValue(null) },
    groupDocMountLinks: { findByGroupId: jest.fn().mockResolvedValue([]) },
    projectDocMountLinks: {
      findByProjectId: jest.fn().mockResolvedValue(opts.linked.map((s) => ({ mountPointId: s.id }))),
    },
    projects: {
      findById: jest.fn().mockResolvedValue({ id: PROJECT_ID, officialMountPointId: opts.officialMountPointId }),
      findByIdRaw: jest.fn().mockResolvedValue({ id: PROJECT_ID, officialMountPointId: opts.officialMountPointId }),
      canCharacterParticipate: jest.fn().mockResolvedValue(true),
    },
    docMountPoints: {
      findById: jest.fn().mockImplementation(async (id: string) => stores.find((s) => s.id === id) ?? null),
      findEnabled: jest.fn().mockResolvedValue(stores),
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

const listedPaths = (result: Awaited<ReturnType<typeof handleListFiles>>) =>
  (result.result?.files ?? []).map((f) => f.path).sort();

beforeEach(async () => {
  jest.clearAllMocks();
  // <tmp>/instance/files/{_general,proj-1}  — the retired general directory and the legacy project directory
  // <tmp>/instance/mounts/shelf             — a filesystem-backed store
  // <tmp>/instance/private                  — beside them, inside no store
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-list-folder-')));
  dataDir = path.join(tmp, 'instance');
  storeDir = path.join(dataDir, 'mounts', 'shelf');
  for (const base of [path.join(dataDir, 'files', '_general'), path.join(dataDir, 'files', PROJECT_ID), storeDir]) {
    await fs.mkdir(path.join(base, 'Notes', 'Deep'), { recursive: true });
    await fs.writeFile(path.join(base, 'top.md'), 'top');
    await fs.writeFile(path.join(base, 'Notes', 'inside.md'), 'inside');
    await fs.writeFile(path.join(base, 'Notes', 'Deep', 'deeper.md'), 'deeper');
    // A link inside the base that leads out of it.
    await fs.symlink(path.join(dataDir, 'private'), path.join(base, 'Elsewhere'), 'dir');
  }
  await fs.mkdir(path.join(dataDir, 'private'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'private', 'ledger.md'), 'not in any store');

  savedDataDir = process.env.QUILLTAP_DATA_DIR;
  process.env.QUILLTAP_DATA_DIR = dataDir;
  jest.mocked(listDatabaseFiles).mockResolvedValue([] as never);
});

afterEach(async () => {
  if (savedDataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
  else process.env.QUILLTAP_DATA_DIR = savedDataDir;
  await fs.rm(tmp, { recursive: true, force: true });
});

/** One arrangement per filesystem branch of the listing. */
const BRANCHES: Array<[string, () => void, Record<string, unknown>]> = [
  [
    'the Quilltap General store',
    () => mockWorld({ linked: [], officialMountPointId: null, generalMountPointId: 'mp-shelf' }),
    { scope: 'general' },
  ],
  ['a project\'s legacy directory', () => mockWorld({ linked: [], officialMountPointId: null }), { scope: 'project' }],
  [
    'a project\'s filesystem store',
    () => mockWorld({ linked: [{ id: 'mp-shelf' }], officialMountPointId: 'mp-shelf' }),
    { scope: 'project' },
  ],
  [
    'a filesystem document store',
    () => mockWorld({ linked: [{ id: 'mp-shelf' }], officialMountPointId: null }),
    { scope: 'document_store', mount_point: 'Shelf' },
  ],
];

describe.each(BRANCHES)('doc_list_files in %s', (_where, arrange, address) => {
  beforeEach(() => arrange());

  it('lists a folder inside the base, by paths relative to the base', async () => {
    const result = await handleListFiles({ ...address, folder: 'Notes' } as never, context);
    expect(result.success).toBe(true);
    expect(listedPaths(result)).toEqual(['Notes/Deep', 'Notes/Deep/deeper.md', 'Notes/inside.md']);
  });

  it.each(['./Notes', 'Notes//', '.\\Notes', 'Notes/'])(
    'reads the folder %j in its canonical form',
    async (folder) => {
      const result = await handleListFiles({ ...address, folder } as never, context);
      expect(result.success).toBe(true);
      expect(listedPaths(result).every((p) => p.startsWith('Notes/'))).toBe(true);
      expect(listedPaths(result).length).toBeGreaterThan(0);
    },
  );

  it.each(['../..', '..', 'Notes/../..', '..\\..'])('refuses the folder %j', async (folder) => {
    await expect(handleListFiles({ ...address, folder } as never, context)).rejects.toMatchObject({
      code: 'TRAVERSAL_ATTEMPT',
    });
  });

  it('refuses an absolute folder', async () => {
    await expect(
      handleListFiles({ ...address, folder: path.join(dataDir, 'private') } as never, context),
    ).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });

  it('refuses a folder that leads out of the base through a link', async () => {
    await expect(handleListFiles({ ...address, folder: 'Elsewhere' } as never, context)).rejects.toMatchObject({
      code: 'TRAVERSAL_ATTEMPT',
    });
  });

  it('lists from the base when no folder is given, and never follows a link out of it', async () => {
    const result = await handleListFiles({ ...address } as never, context);
    expect(result.success).toBe(true);
    expect(listedPaths(result)).toEqual(['Notes', 'Notes/Deep', 'Notes/Deep/deeper.md', 'Notes/inside.md', 'top.md']);
  });
});

describe('doc_list_files in the general scope (#402)', () => {
  it('lists the Quilltap General store, never a file left in the retired _general directory', async () => {
    await fs.writeFile(path.join(dataDir, 'files', '_general', 'legacy-only.md'), 'left behind');
    mockWorld({ linked: [], officialMountPointId: null, generalMountPointId: 'mp-shelf' });
    const result = await handleListFiles({ scope: 'general' } as never, context);
    expect(result.success).toBe(true);
    expect(listedPaths(result)).not.toContain('legacy-only.md');
    expect(listedPaths(result)).toContain('top.md');
  });

  it('asks a database-backed General store for the canonical folder', async () => {
    mockWorld({ linked: [], officialMountPointId: null, generalMountPointId: 'mp-db' });
    await handleListFiles({ scope: 'general', folder: './Notes//' } as never, context);
    expect(listDatabaseFiles).toHaveBeenCalledWith('mp-db', { folder: 'Notes', recursive: true });
  });

  it('lists nothing when the instance has no Quilltap General store', async () => {
    mockWorld({ linked: [], officialMountPointId: null, generalMountPointId: null });
    const result = await handleListFiles({ scope: 'general' } as never, context);
    expect(result.success).toBe(true);
    expect(listedPaths(result)).toEqual([]);
  });
});

describe('doc_list_files in a database-backed store', () => {
  beforeEach(() => mockWorld({ linked: [{ id: 'mp-db' }], officialMountPointId: null }));

  it('asks the store for the canonical folder', async () => {
    await handleListFiles({ scope: 'document_store', mount_point: 'Archive', folder: './Notes//' } as never, context);
    expect(listDatabaseFiles).toHaveBeenCalledWith('mp-db', { folder: 'Notes', recursive: true });
  });

  it('reads the store root as no folder at all', async () => {
    await handleListFiles({ scope: 'document_store', mount_point: 'Archive', folder: './' } as never, context);
    expect(listDatabaseFiles).toHaveBeenCalledWith('mp-db', { folder: undefined, recursive: true });
  });

  it('refuses a folder with a traversal segment before the store is asked', async () => {
    await expect(
      handleListFiles({ scope: 'document_store', mount_point: 'Archive', folder: '../..' } as never, context),
    ).rejects.toMatchObject({ code: 'TRAVERSAL_ATTEMPT' });
    expect(listDatabaseFiles).not.toHaveBeenCalled();
  });

  it('takes a qtap:// folder address through the same rule', async () => {
    await handleListFiles({ uri: 'qtap://Archive/.%2FNotes/' } as never, context);
    expect(listDatabaseFiles).toHaveBeenCalledWith('mp-db', { folder: 'Notes', recursive: true });
  });
});
