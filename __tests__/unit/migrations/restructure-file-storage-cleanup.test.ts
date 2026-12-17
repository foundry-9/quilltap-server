/**
 * restructure-file-storage-cleanup-v1 (#743, #735): what is still under
 * users/ is never deleted. A file a row points at stays; anything else is
 * moved aside. Without a `files` table there is nothing to do.
 *
 * Guards: migrations/scripts/restructure-file-storage-cleanup.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => mainDb().prepare(sql).all(...params)),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
  };
});

jest.mock('../../../lib/paths', () => ({
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

import {
  restructureFileStorageCleanupMigration as migration,
  LEFTOVERS_DIR_NAME,
} from '../../../migrations/scripts/restructure-file-storage-cleanup';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let filesDir: string;
let db: any;

function write(relativePath: string, bytes: string): void {
  const target = path.join(filesDir, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function exists(relativePath: string): boolean {
  return fs.existsSync(path.join(filesDir, relativePath));
}

function addRow(id: string, storageKey: string, originalFilename: string): void {
  db.prepare('INSERT INTO files (id, storageKey, originalFilename, updatedAt) VALUES (?, ?, ?, ?)').run(id, storageKey, originalFilename, '2026-01-01T00:00:00.000Z');
}

beforeEach(() => {
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restructure-cleanup-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  db = new Database(':memory:');
  db.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "storageKey" TEXT, "originalFilename" TEXT, "projectId" TEXT, "folderPath" TEXT, "updatedAt" TEXT)');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('restructure-file-storage-cleanup-v1', () => {
  it('moves a file no row points at aside instead of deleting it', async () => {
    write('users/u1/_general/orphan_letter.txt', 'the only copy');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 unclaimed file(s) under users/ set aside');
    expect(fs.readFileSync(path.join(filesDir, LEFTOVERS_DIR_NAME, 'u1/_general/orphan_letter.txt'), 'utf-8')).toBe('the only copy');
    // Emptied, the old tree is removed.
    expect(exists('users')).toBe(false);
  });

  it('leaves a file a row still points at where it is', async () => {
    addRow('f1', 'users/u1/_general/f1_map.png', 'map.png');
    write('users/u1/_general/f1_map.png', 'map bytes');
    write('users/u1/_general/orphan.txt', 'unclaimed');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 file(s) under users/ still in use');
    expect(fs.readFileSync(path.join(filesDir, 'users/u1/_general/f1_map.png'), 'utf-8')).toBe('map bytes');
    expect(exists('users/u1/_general/orphan.txt')).toBe(false);
    expect(exists(`${LEFTOVERS_DIR_NAME}/u1/_general/orphan.txt`)).toBe(true);
  });

  it('still removes sidecar junk and moves thumbnails', async () => {
    write('users/u1/_general/f1_map.png.meta.json', '{}');
    write('users/u1/.DS_Store', '');
    write('users/u1/thumbnails/f1_150.webp', 'thumb');

    expect((await migration.run()).success).toBe(true);

    expect(exists('_thumbnails/f1_150.webp')).toBe(true);
    expect(exists('users')).toBe(false);
    expect(exists(LEFTOVERS_DIR_NAME)).toBe(false);
  });

  it('skips a category file it cannot copy instead of failing', async () => {
    addRow('good', 'IMAGE/good_map.png', 'map.png');
    write('IMAGE/good_map.png', 'map bytes');
    addRow('long', 'IMAGE/long_x.txt', `${'x'.repeat(300)}.txt`);
    write('IMAGE/long_x.txt', 'long bytes');

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.message).toContain('1 file(s) could not be moved');
    expect((db.prepare(`SELECT storageKey FROM files WHERE id = 'good'`).get() as { storageKey: string }).storageKey).toBe('_general/map.png');
    expect((db.prepare(`SELECT storageKey FROM files WHERE id = 'long'`).get() as { storageKey: string }).storageKey).toBe('IMAGE/long_x.txt');
    expect(fs.readFileSync(path.join(filesDir, 'IMAGE/long_x.txt'), 'utf-8')).toBe('long bytes');
  });

  it('has nothing to do without a files table, whatever directories exist', async () => {
    db.exec('DROP TABLE "files"');
    write('users/someone/keepsake.txt', 'not ours');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
