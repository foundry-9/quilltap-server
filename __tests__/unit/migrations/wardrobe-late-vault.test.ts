/**
 * drop-wardrobe-items-table-v1 and a vault made after the projection (#761).
 *
 * The one-time wardrobe projection skips a character that has no vault and
 * sets its flag anyway. Given a vault later, that character has a vault and
 * rows that were projected nowhere, and the drop used to go ahead on "every
 * owning character has a vault". It now waits until the rows are proven to
 * be in the vault: the projection recorded the character, or the vault holds
 * one of the rows.
 *
 * Real SQLite on both databases, so the proof itself is what is tested.
 *
 * Guards: migrations/scripts/drop-wardrobe-items-table-v1.ts and
 * migrations/lib/wardrobe-projection-evidence.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => mainDb().prepare(sql).all(...params)),
    tableExists: actual.tableExists,
    columnExists: actual.columnExists,
    openMountIndexDbIfPresent: jest.fn(() => {
      const file = (global as Record<string, any>).__testMountIndexPath as string | null;
      return file ? new (require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')))(file) : null;
    }),
  };
});

jest.mock('../../../lib/paths', () => ({
  getBaseDataDir: jest.fn(() => (global as Record<string, unknown>).__testBaseDir as string),
}));

import { dropWardrobeItemsTableMigration as drop } from '../../../migrations/scripts/drop-wardrobe-items-table-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;
let baseDir: string;
let mountIndexPath: string;

function seedGarment(vaultId: string, itemId: string) {
  const mount = new Database(mountIndexPath);
  mount
    .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath) VALUES (?, ?, ?, ?)')
    .run(`link-${vaultId}-${itemId}`, `file-${vaultId}-${itemId}`, vaultId, `Wardrobe/${itemId}.md`);
  mount
    .prepare('INSERT INTO doc_mount_documents (id, fileId, content) VALUES (?, ?, ?)')
    .run(`doc-${vaultId}-${itemId}`, `file-${vaultId}-${itemId}`, `---\nid: ${itemId}\ntitle: Cloak\n---\n`);
  mount.close();
}

beforeEach(() => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wardrobe-late-vault-'));
  (global as Record<string, unknown>).__testBaseDir = baseDir;
  db = new Database(':memory:');
  db.exec('CREATE TABLE characters (id TEXT PRIMARY KEY, characterDocumentMountPointId TEXT)');
  db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec('CREATE TABLE wardrobe_items (id TEXT PRIMARY KEY, characterId TEXT, title TEXT)');
  db.exec(`INSERT INTO instance_settings VALUES ('wardrobe_folder_migrated_v1', 'true'), ('shared_wardrobe_moved_to_general_v1', 'true')`);
  // One character was projected at the first start; the other had no vault then.
  db.exec(`INSERT INTO characters VALUES ('char-projected', 'vault-projected'), ('char-late', NULL)`);
  db.exec(`INSERT INTO wardrobe_items VALUES ('w1', 'char-projected', 'Greatcoat'), ('w2', 'char-late', 'Travelling cloak')`);
  db.exec(`INSERT INTO instance_settings VALUES ('wardrobe_folder_projected_characters_v1', '["char-projected"]')`);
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

const giveTheLateCharacterAVault = () =>
  db.exec(`UPDATE characters SET characterDocumentMountPointId = 'vault-late' WHERE id = 'char-late'`);

describe('drop-wardrobe-items-table-v1 with a character skipped by the projection', () => {
  it('waits while the character has no vault', async () => {
    expect(await drop.shouldRun()).toBe(false);
  });

  it('still waits once the character has a vault that holds none of its rows', async () => {
    giveTheLateCharacterAVault();
    expect(await drop.shouldRun()).toBe(false);
  });

  it('still waits when the mount index is not there to say what the vault holds', async () => {
    giveTheLateCharacterAVault();
    (global as Record<string, unknown>).__testMountIndexPath = null;
    expect(await drop.shouldRun()).toBe(false);
  });

  it('goes ahead once the catch-up pass has recorded the character', async () => {
    giveTheLateCharacterAVault();
    db.exec(`UPDATE instance_settings SET value = '["char-late","char-projected"]' WHERE key = 'wardrobe_folder_projected_characters_v1'`);
    expect(await drop.shouldRun()).toBe(true);
  });

  it('goes ahead, with no record at all, when each vault holds one of its character\'s rows', async () => {
    giveTheLateCharacterAVault();
    db.exec(`DELETE FROM instance_settings WHERE key = 'wardrobe_folder_projected_characters_v1'`);
    seedGarment('vault-projected', 'w1');
    expect(await drop.shouldRun()).toBe(false);
    seedGarment('vault-late', 'w2');
    expect(await drop.shouldRun()).toBe(true);
  });

  it('is not held by rows whose character no longer exists, or that have no owner', async () => {
    db.exec(`DELETE FROM characters WHERE id = 'char-late'`);
    db.exec(`INSERT INTO wardrobe_items VALUES ('w3', NULL, 'Shared scarf')`);
    expect(await drop.shouldRun()).toBe(true);
  });
});
