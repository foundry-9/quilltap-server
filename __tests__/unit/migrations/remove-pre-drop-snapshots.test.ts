/**
 * remove-outfit-presets-snapshot-v1 and remove-wardrobe-items-snapshot-v1
 * (#752): the cleartext JSON snapshots the two table drops left in
 * `<instance>/backup/` are removed, except a wardrobe snapshot that may hold
 * the only copy of a character's wardrobe.
 *
 * Guards: migrations/scripts/remove-outfit-presets-snapshot-v1.ts,
 * migrations/scripts/remove-wardrobe-items-snapshot-v1.ts and
 * migrations/lib/pre-drop-snapshots.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/warnings', () => ({ addMigrationWarning: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    tableExists: actual.tableExists,
    columnExists: actual.columnExists,
    // A second handle on the test's mount index, which the migration closes.
    openMountIndexDbIfPresent: jest.fn(() => {
      const file = (global as Record<string, any>).__testMountIndexPath as string | null;
      return file ? new (require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')))(file) : null;
    }),
  };
});

jest.mock('../../../lib/paths', () => ({
  getBaseDataDir: jest.fn(() => (global as Record<string, unknown>).__testBaseDir as string),
}));

import { removeOutfitPresetsSnapshotMigration as presets } from '../../../migrations/scripts/remove-outfit-presets-snapshot-v1';
import { removeWardrobeItemsSnapshotMigration as wardrobe } from '../../../migrations/scripts/remove-wardrobe-items-snapshot-v1';
import { addMigrationWarning } from '../../../migrations/lib/warnings';
import { migrations } from '../../../migrations/scripts';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const DROPPED_AT = '2026-06-01T12:00:00.000Z';

let db: any;
let baseDir: string;
let mountIndexPath: string;

const presetsFile = () => path.join(baseDir, 'backup', 'pre-drop-outfit-presets.json');
const wardrobeFile = () => path.join(baseDir, 'backup', 'pre-drop-wardrobe-items.json');

function writeSnapshot(file: string, rows: Array<Record<string, unknown>>, droppedAt: string | null = DROPPED_AT) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...(droppedAt ? { droppedAt } : {}), rowCount: rows.length, rows }));
}

function seedCharacter(id: string, vaultId: string | null) {
  db.prepare('INSERT INTO characters (id, characterDocumentMountPointId) VALUES (?, ?)').run(id, vaultId);
}

/** A garment file in a vault's Wardrobe/ folder, carrying an item id as the projection writes it. */
function seedGarment(vaultId: string, itemId: string, relativePath = `Wardrobe/${itemId}.md`, idLine = `id: ${itemId}`) {
  const mount = new Database(mountIndexPath);
  const fileId = `file-${vaultId}-${itemId}`;
  mount
    .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath) VALUES (?, ?, ?, ?)')
    .run(`link-${vaultId}-${itemId}`, fileId, vaultId, relativePath);
  mount
    .prepare('INSERT INTO doc_mount_documents (id, fileId, content) VALUES (?, ?, ?)')
    .run(`doc-${vaultId}-${itemId}`, fileId, `---\n${idLine}\ntitle: Greatcoat\n---\nA long coat.`);
  mount.close();
}

function recordProjected(...characterIds: string[]) {
  db.prepare('INSERT INTO instance_settings (key, value) VALUES (?, ?)').run(
    'wardrobe_folder_projected_characters_v1',
    JSON.stringify(characterIds),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-drop-snapshots-'));
  (global as Record<string, unknown>).__testBaseDir = baseDir;
  db = new Database(':memory:');
  db.exec('CREATE TABLE characters (id TEXT PRIMARY KEY, characterDocumentMountPointId TEXT)');
  db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  (global as Record<string, unknown>).__testMainDb = db;
  mountIndexPath = path.join(baseDir, 'mount-index.db');
  const mount = new Database(mountIndexPath);
  mount.exec('CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT)');
  mount.exec('CREATE TABLE doc_mount_documents (id TEXT PRIMARY KEY, fileId TEXT, content TEXT)');
  mount.close();
  (global as Record<string, unknown>).__testMountIndexPath = mountIndexPath;
});

afterEach(() => {
  db.close();
  fs.rmSync(baseDir, { recursive: true, force: true });
});

describe('remove-outfit-presets-snapshot-v1', () => {
  it('has nothing to do when the file is not there', async () => {
    expect(await presets.shouldRun()).toBe(false);
  });

  it('removes the snapshot, and the backup directory once it is empty', async () => {
    writeSnapshot(presetsFile(), [{ id: 'p1', name: 'Travelling' }]);

    expect(await presets.shouldRun()).toBe(true);
    const result = await presets.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(fs.existsSync(path.join(baseDir, 'backup'))).toBe(false);
    expect(await presets.shouldRun()).toBe(false);
  });

  it('leaves the backup directory when something else is in it', async () => {
    writeSnapshot(presetsFile(), []);
    writeSnapshot(wardrobeFile(), []);

    await presets.run();

    expect(fs.existsSync(presetsFile())).toBe(false);
    expect(fs.existsSync(wardrobeFile())).toBe(true);
  });
});

describe('remove-wardrobe-items-snapshot-v1', () => {
  it('waits while wardrobe_items still exists, and is never settled by the baseline while it waits', async () => {
    db.exec('CREATE TABLE wardrobe_items (id TEXT PRIMARY KEY, characterId TEXT)');
    writeSnapshot(wardrobeFile(), []);

    expect(await wardrobe.shouldRun()).toBe(false);
    expect(wardrobe.skipMeansNotYet).toBe(true);
    expect(fs.existsSync(wardrobeFile())).toBe(true);
  });

  it('records itself with nothing to remove once the table is gone', async () => {
    expect(await wardrobe.shouldRun()).toBe(true);
    expect(await wardrobe.run()).toMatchObject({ success: true, itemsAffected: 0 });
  });

  it('removes a snapshot whose rows are all held elsewhere', async () => {
    seedCharacter('char-vaulted', 'vault-1');
    // One of the character's two rows is still in its vault; the other was deleted since.
    seedGarment('vault-1', 'w1', 'Wardrobe/Outerwear/greatcoat.md');
    writeSnapshot(wardrobeFile(), [
      { id: 'w1', characterId: 'char-vaulted', title: 'Greatcoat' },
      { id: 'w4', characterId: 'char-vaulted', title: 'Deleted since' },
      { id: 'w2', characterId: null, title: 'Shared scarf' },
      { id: 'w3', characterId: 'char-deleted', title: 'Gone with its owner' },
    ]);

    const result = await wardrobe.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(fs.existsSync(wardrobeFile())).toBe(false);
    expect(fs.existsSync(path.join(baseDir, 'backup'))).toBe(false);
    expect(addMigrationWarning).not.toHaveBeenCalled();
  });

  it('reads a quoted id in a garment file', async () => {
    seedCharacter('c', 'v');
    seedGarment('v', 'w1', 'Wardrobe/greatcoat.md', 'id: "w1"');
    writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'c' }]);

    await wardrobe.run();

    expect(fs.existsSync(wardrobeFile())).toBe(false);
  });

  it('removes a snapshot when the projection recorded the character, whatever its vault holds now', async () => {
    seedCharacter('c', 'v');
    recordProjected('c');
    writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'c' }]);

    await wardrobe.run();

    expect(fs.existsSync(wardrobeFile())).toBe(false);
  });

  it('keeps a snapshot that holds rows of a character with no vault, and tells the user', async () => {
    seedCharacter('char-vaultless', null);
    writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'char-vaultless', title: 'Greatcoat' }]);

    const result = await wardrobe.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    expect(result.message).toMatch(/have no vault/);
    expect(fs.existsSync(wardrobeFile())).toBe(true);
    expect(addMigrationWarning).toHaveBeenCalledWith(expect.stringContaining(wardrobeFile()));
  });

  // #761: a vault made after the projection, however old it is by the time
  // the snapshot is judged, holds none of the rows.
  it('keeps a snapshot when a character has a vault that holds none of its rows', async () => {
    seedCharacter('char-late', 'vault-late');
    seedCharacter('char-other', 'vault-other');
    // Another vault holding the id proves nothing about this character's, nor
    // does a file outside Wardrobe/, nor a garment added by hand since.
    seedGarment('vault-other', 'w1');
    seedGarment('vault-late', 'w1', 'Notes/w1.md');
    seedGarment('vault-late', 'hand-made');
    writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'char-late', title: 'Greatcoat' }]);

    const result = await wardrobe.run();

    expect(result.message).toMatch(/holds none of them/);
    expect(fs.existsSync(wardrobeFile())).toBe(true);
    expect(addMigrationWarning).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the file is not JSON', () => { fs.mkdirSync(path.dirname(wardrobeFile()), { recursive: true }); fs.writeFileSync(wardrobeFile(), '{"rows": ['); }],
    ['the file has no rows array', () => writeSnapshot(wardrobeFile(), 'nope' as never)],
    ['the mount index is missing', () => { seedCharacter('c', 'v'); (global as Record<string, unknown>).__testMountIndexPath = null; writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'c' }]); }],
    ['the mount index has no documents table', () => {
      seedCharacter('c', 'v');
      const mount = new Database(mountIndexPath);
      mount.exec('DROP TABLE doc_mount_documents');
      mount.close();
      writeSnapshot(wardrobeFile(), [{ id: 'w1', characterId: 'c' }]);
    }],
  ])('keeps a snapshot it cannot judge: %s', async (_name, arrange) => {
    arrange();

    const result = await wardrobe.run();

    expect(result.success).toBe(true);
    expect(fs.existsSync(wardrobeFile())).toBe(true);
    expect(addMigrationWarning).toHaveBeenCalledTimes(1);
  });
});

describe('the registry', () => {
  it('lists both, the wardrobe one after its drop', () => {
    const ids = migrations.map((m) => m.id);
    expect(ids).toContain(presets.id);
    expect(ids.indexOf(wardrobe.id)).toBeGreaterThan(ids.indexOf('drop-wardrobe-items-table-v1'));
    expect(wardrobe.dependsOn).toEqual(['drop-wardrobe-items-table-v1', 'drop-resurrected-wardrobe-items-table-v1']);
  });
});
