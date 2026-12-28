/**
 * The three built-in stores (Quilltap General, Quilltap Uploads, Lantern
 * Backgrounds) are made again when a wipe or a restore leaves the instance
 * without them (refactor 5.1, S15.P1). One-time migrations made them, and
 * nothing did afterwards: Delete All Data removed them, their pointers named
 * nothing, and no restart brought them back.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    trace: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

jest.mock('@/lib/backup/restore/archive', () => {
  const actual = jest.requireActual('@/lib/backup/restore/archive');
  return { ...actual, parseBackupZip: jest.fn(actual.parseBackupZip) };
});

import fs from 'fs';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createBackup } from '@/lib/backup/backup-service';
import { parseBackupZip } from '@/lib/backup/restore/archive';
import { restore } from '@/lib/backup/restore/restore';
import { deleteAllUserData, deleteUserData } from '@/lib/backup/restore/delete-service';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import type { StartupContext } from '@/lib/startup/phases/types';

const BUILT_IN = {
  generalMountPointId: { name: 'Quilltap General', folders: ['Scenarios'] },
  userUploadsMountPointId: {
    name: 'Quilltap Uploads',
    folders: ['chat', 'diagnostics', 'images', 'restored', 'shell', 'uploads'],
  },
  lanternBackgroundsMountPointId: { name: 'Lantern Backgrounds', folders: ['generated', 'tool'] },
} as const;
type Pointer = keyof typeof BUILT_IN;
const POINTERS = Object.keys(BUILT_IN) as Pointer[];

let instance: RealInstance;
const zips: string[] = [];

const main = () => getRawDatabase()!;
const mounts = () => getRawMountIndexDatabase()!;
const stores = () => getRepositories().docMountPoints;
const pointer = (key: Pointer) =>
  (main().prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?').get(key) as { value: string } | undefined)?.value;
const pointers = () => Object.fromEntries(POINTERS.map((key) => [key, pointer(key)]));
const storeRows = () =>
  mounts().prepare('SELECT id, name, mountType, storeType, updatedAt FROM doc_mount_points ORDER BY id').all() as Array<{
    id: string; name: string; mountType: string; storeType: string;
  }>;
const foldersOf = (id: string | undefined) =>
  (mounts().prepare('SELECT path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(id) as Array<{ path: string }>)
    .map((row) => row.path);

/** Every pointer names a store that is there, of the right name and kind, with its folders. */
function expectBuiltInStores(names: Partial<Record<Pointer, string>> = {}): void {
  const rows = storeRows();
  for (const key of POINTERS) {
    expect({ key, store: rows.find((row) => row.id === pointer(key)) }).toMatchObject({
      key,
      store: { name: names[key] ?? BUILT_IN[key].name, mountType: 'database', storeType: 'documents' },
    });
    expect(foldersOf(pointer(key))).toEqual(expect.arrayContaining([...BUILT_IN[key].folders]));
  }
}

const upload = (filename: string) => writeUserUploadToMountStore({
  filename, content: Buffer.from('The lamps are lit.'), contentType: 'text/plain', subfolder: 'uploads',
});

/** The steps of a start that see to General: the new phase, by its place in the table. */
async function startUpAgain(): Promise<void> {
  const phase = SERVER_STARTUP_PHASES.find((p) => p.id === 'ensure-built-in-stores');
  if (!phase) throw new Error('No start-up phase makes the built-in stores');
  await phase.run({} as StartupContext);
}

const newStore = (name: string, fields: Record<string, unknown> = {}) => stores().create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0, ...fields,
} as never);

beforeAll(async () => {
  instance = await startRealInstance('built-in-stores');
}, 240_000);

afterAll(async () => {
  for (const zip of zips) fs.rmSync(zip, { force: true });
  await instance?.stop();
});

describe('Delete All Data (L283)', () => {
  it('leaves the three built-in stores there, empty and in use', async () => {
    expectBuiltInStores();
    await upload('old.txt');
    const before = pointers();

    const summary = await deleteAllUserData();

    expectBuiltInStores();
    expect(storeRows()).toHaveLength(3);
    for (const key of POINTERS) expect(pointer(key)).not.toBe(before[key]);
    expect((mounts().prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get() as { n: number }).n).toBe(0);
    expect(summary.warnings ?? []).toEqual([]);

    const stored = await upload('new.txt');
    expect(stored.relativePath).toBe('uploads/new.txt');
  }, 240_000);

  it('says so, and still reports what it deleted, when the stores cannot be made', async () => {
    const create = jest.spyOn(stores(), 'create').mockRejectedValue(new Error('database is locked'));
    try {
      const summary = await deleteAllUserData();
      expect(summary.warnings).toEqual([expect.stringMatching(/built-in document stores.*next start/i)]);
      expect(storeRows()).toEqual([]);
    } finally {
      create.mockRestore();
    }
    await startUpAgain();
    expectBuiltInStores();
  }, 240_000);
});

describe('start-up', () => {
  it('gives the stores back to an instance that lost them', async () => {
    await deleteUserData();
    expect(storeRows()).toEqual([]);

    await startUpAgain();

    expectBuiltInStores();
    await upload('after-restart.txt');
  }, 240_000);

  it('makes them when no pointer was ever written, and with an empty one', async () => {
    await deleteUserData();
    main().prepare(`DELETE FROM "instance_settings" WHERE "key" = 'generalMountPointId'`).run();
    main().prepare(`UPDATE "instance_settings" SET "value" = '' WHERE "key" = 'userUploadsMountPointId'`).run();

    await startUpAgain();

    expectBuiltInStores();
  }, 240_000);

  it('changes nothing when they are there, also two at once', async () => {
    const before = { pointers: pointers(), stores: storeRows() };

    await Promise.all([startUpAgain(), startUpAgain()]);

    expect({ pointers: pointers(), stores: storeRows() }).toEqual(before);
  }, 240_000);

  it('makes one of each when two ask at once', async () => {
    await deleteUserData();

    await Promise.all([startUpAgain(), startUpAgain()]);

    expect(storeRows()).toHaveLength(3);
    expectBuiltInStores();
  }, 240_000);

  it('keeps a store that was renamed: the pointer says which it is', async () => {
    await stores().update(pointer('generalMountPointId')!, { name: 'The Common Room' });
    const before = pointers();

    await startUpAgain();

    expect(pointers()).toEqual(before);
    expect(storeRows()).toHaveLength(3);
  }, 240_000);
});

describe('a store without a pointer', () => {
  it('is adopted, and given the folders it lacks', async () => {
    await deleteUserData();
    const { id } = await newStore('Quilltap Uploads');

    await startUpAgain();

    expect(pointer('userUploadsMountPointId')).toBe(id);
    expect(storeRows()).toHaveLength(3);
    expectBuiltInStores();
  }, 240_000);

  it('is left alone when it is another kind of store that has the name', async () => {
    await deleteUserData();
    const folder = await newStore('quilltap general', { mountType: 'filesystem', basePath: instance.baseDir });

    await startUpAgain();

    expect(pointer('generalMountPointId')).not.toBe(folder.id);
    expectBuiltInStores({ generalMountPointId: 'Quilltap General (2)' });
  }, 240_000);
});

describe('what cannot be read is not missing', () => {
  /** Statements naming `table` fail as a locked database's do. */
  function failReadsOf(db: { prepare: (sql: string) => unknown }, matches: (sql: string) => boolean): jest.SpyInstance {
    const real = db.prepare.bind(db);
    return jest.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (matches(sql)) throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      return real(sql);
    });
  }

  it.each([
    ['the pointers', () => failReadsOf(main() as never, (sql) => /^\s*SELECT.*instance_settings/i.test(sql))],
    ['the stores', () => failReadsOf(mounts() as never, (sql) => /^\s*SELECT.*doc_mount_points/i.test(sql))],
  ])('makes nothing when %s cannot be read', async (_what, fail) => {
    await deleteUserData();
    const before = pointers();

    const spy = fail();
    try {
      await expect(startUpAgain()).rejects.toThrow(/built-in stores/);
    } finally {
      spy.mockRestore();
    }

    expect(storeRows()).toEqual([]);
    expect(pointers()).toEqual(before);
    await startUpAgain();
    expectBuiltInStores();
  }, 240_000);

  it('makes no second store for a pointer whose row is damaged, and makes the others', async () => {
    await deleteUserData();
    await startUpAgain();
    const general = pointer('generalMountPointId')!;
    mounts().prepare(`UPDATE doc_mount_points SET mountType = 'gaslight' WHERE id = ?`).run(general);
    mounts().prepare('DELETE FROM doc_mount_points WHERE id = ?').run(pointer('lanternBackgroundsMountPointId'));

    await expect(startUpAgain()).rejects.toThrow(/Quilltap General/);

    expect(pointer('generalMountPointId')).toBe(general);
    expect(storeRows()).toHaveLength(3);
    expect(storeRows().map((row) => row.id)).toContain(pointer('lanternBackgroundsMountPointId'));
  }, 240_000);
});

describe('a restore', () => {
  /** A backup of an instance that has none of the three, as one wiped before 5.1 is. */
  async function backupWithoutThem(): Promise<string> {
    await deleteUserData();
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    return zipPath;
  }

  it.each(['replace', 'new-account'] as const)('ends with the stores when the backup (%s) has none', async (mode) => {
    const zipPath = await backupWithoutThem();
    await startUpAgain();

    const summary = await restore(zipPath, { mode });

    expect(summary.warnings.filter((warning) => /built-in/i.test(warning))).toEqual([]);
    expect(storeRows()).toHaveLength(3);
    expectBuiltInStores();
  }, 240_000);

  it("keeps the archive's own stores, under their own names", async () => {
    await deleteUserData();
    await startUpAgain();
    await upload('kept.txt');
    const archived = pointers();
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    await deleteAllUserData();

    await restore(zipPath, { mode: 'replace' });

    expect(pointers()).toEqual(archived);
    expect(storeRows()).toHaveLength(3);
    expectBuiltInStores();
  }, 240_000);

  /** The next restore reads the archive with these parts of its data replaced, as an older backup would hold them. */
  function asOldBackupWith(zipPath: string, parts: Record<string, unknown>): void {
    jest.mocked(parseBackupZip).mockImplementationOnce(async () => {
      const archive = await (jest.requireActual('@/lib/backup/restore/archive') as { parseBackupZip: typeof parseBackupZip }).parseBackupZip(zipPath);
      return { ...archive, data: { ...archive.data, ...parts } } as never;
    });
  }

  /**
   * The same backup as one made before 4.4 would list a file: a `files.json`
   * row whose bytes are on disk and in no store, so the restore puts them into
   * Quilltap Uploads itself.
   */
  function asOldBackupWithAFile(zipPath: string, storageKey: string): void {
    const now = new Date().toISOString();
    asOldBackupWith(zipPath, {
      files: [{
        id: crypto.randomUUID(), userId: SINGLE_USER_ID, sha256: 'a'.repeat(64), originalFilename: 'ledger.txt', mimeType: 'text/plain',
        size: 18, linkedTo: [], source: 'UPLOADED', category: 'DOCUMENT', tags: [], projectId: null, folderPath: '/', storageKey,
        createdAt: now, updatedAt: now,
      }],
    });
  }

  /** Where the instance stands when the backup is restored. */
  const RESTORED_INTO: Array<[string, () => Promise<void>]> = [
    ['after Delete All Data', async () => { await deleteAllUserData(); }],
    ['into an instance whose stores are others', async () => { await deleteUserData(); await startUpAgain(); }],
    ['over the instance it came from', async () => undefined],
  ];

  it.each(RESTORED_INTO)("puts an old backup's loose file into Quilltap Uploads: %s", async (_where, before) => {
    await deleteUserData();
    await startUpAgain();
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    await before();
    const storageKey = 'loose/ledger.txt';
    fs.mkdirSync(path.join(instance.baseDir, 'files', 'loose'), { recursive: true });
    fs.writeFileSync(path.join(instance.baseDir, 'files', storageKey), 'The lamps are lit.');
    asOldBackupWithAFile(zipPath, storageKey);

    const summary = await restore(zipPath, { mode: 'replace' });

    expect(summary.warnings.filter((warning) => /ledger|file\(s\)/i.test(warning))).toEqual([]);
    const paths = mounts().prepare('SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ?').all(pointer('userUploadsMountPointId'));
    expect(paths).toEqual([{ relativePath: 'restored/ledger.txt' }]);
    expectBuiltInStores();
  }, 240_000);

  /** A row of the wardrobe table backups made before 4.7 carry (`wardrobe-items.json`). */
  function wardrobeRow(title: string, fields: Record<string, unknown> = {}) {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(), characterId: null, title, description: 'Two brass buttons.', types: ['top'], componentItemIds: [],
      appropriateness: null, isDefault: false, replace: false, migratedFromClothingRecordId: null, archivedAt: null,
      createdAt: now, updatedAt: now, ...fields,
    };
  }
  const wardrobeLinks = (): unknown[] =>
    mounts().prepare(`SELECT mountPointId, relativePath FROM doc_mount_file_links WHERE relativePath LIKE 'Wardrobe/%.md' ORDER BY relativePath`).all();

  it.each([
    ...RESTORED_INTO.map(([where, before]) => ['replace', where, before] as const),
    ['new-account', 'beside the instance it came from', async (): Promise<void> => undefined] as const,
  ])("puts an old backup's shared wardrobe item into Quilltap General (%s): %s", async (mode, _where, before) => {
    await deleteUserData();
    await startUpAgain();
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    await before();
    asOldBackupWith(zipPath, { wardrobeItems: [wardrobeRow('Plum Waistcoat')] });

    const summary = await restore(zipPath, { mode });

    expect(wardrobeLinks()).toEqual([{ mountPointId: pointer('generalMountPointId'), relativePath: 'Wardrobe/Plum Waistcoat.md' }]);
    expect(storeRows().map((row) => row.id)).toContain(pointer('generalMountPointId'));
    expect(summary.wardrobeItems).toBe(1);
    expect(summary.warnings.filter((warning) => /waistcoat|built-in/i.test(warning))).toEqual([]);
  }, 240_000);

  it("keeps a character's old outfit whole when one of its parts is a shared item", async () => {
    await deleteUserData();
    await startUpAgain();
    const { id: characterId } = await getRepositories().characters.create({ name: 'Odalys Fenwick' } as never);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    zips.push(zipPath);
    await deleteAllUserData();
    const waistcoat = wardrobeRow('Plum Waistcoat');
    const outfit = wardrobeRow('Evening Rig', { characterId, componentItemIds: [waistcoat.id] });
    asOldBackupWith(zipPath, { wardrobeItems: [waistcoat, outfit] });

    const summary = await restore(zipPath, { mode: 'replace' });

    const vaultId = (await getRepositories().characters.findByIdRaw(characterId))!.characterDocumentMountPointId;
    expect(wardrobeLinks()).toEqual([
      { mountPointId: vaultId, relativePath: 'Wardrobe/Evening Rig.md' },
      { mountPointId: pointer('generalMountPointId'), relativePath: 'Wardrobe/Plum Waistcoat.md' },
    ]);
    const owned = await getRepositories().wardrobe.findByCharacterId(characterId);
    expect(owned.find((item) => item.id === outfit.id)?.componentItemIds).toEqual([waistcoat.id]);
    expect(summary.wardrobeItems).toBe(2);
  }, 240_000);

  it('names a shared wardrobe item it could not put back, and writes none, when Quilltap General cannot be made', async () => {
    const zipPath = await backupWithoutThem();
    asOldBackupWith(zipPath, { wardrobeItems: [wardrobeRow('Plum Waistcoat')] });
    const create = jest.spyOn(stores(), 'create').mockRejectedValue(new Error('database is locked'));
    try {
      const summary = await restore(zipPath, { mode: 'replace' });
      expect(summary.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/Plum Waistcoat/)]));
      expect(summary.wardrobeItems).toBe(0);
    } finally {
      create.mockRestore();
    }
    expect(wardrobeLinks()).toEqual([]);
  }, 240_000);
});
