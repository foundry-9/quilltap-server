/**
 * restructure-file-storage-v1 (#735, #743): a file that cannot be copied is
 * skipped rather than failing start-up, a cut-off run's copy is reused rather
 * than duplicated, and without a `files` table there is nothing to do.
 *
 * Guards: migrations/scripts/restructure-file-storage.ts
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

import { restructureFileStorageMigration as migration } from '../../../migrations/scripts/restructure-file-storage';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let filesDir: string;
let db: any;

function addFile(id: string, storageKey: string, originalFilename: string, bytes: string | null): void {
  db.prepare('INSERT INTO files (id, storageKey, originalFilename, updatedAt) VALUES (?, ?, ?, ?)').run(id, storageKey, originalFilename, '2026-01-01T00:00:00.000Z');
  if (bytes !== null) {
    const target = path.join(filesDir, storageKey);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
}

function keyOf(id: string): string {
  return (db.prepare('SELECT storageKey FROM files WHERE id = ?').get(id) as { storageKey: string }).storageKey;
}

function read(key: string): string {
  return fs.readFileSync(path.join(filesDir, key), 'utf-8');
}

beforeEach(() => {
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restructure-files-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  db = new Database(':memory:');
  db.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "storageKey" TEXT, "originalFilename" TEXT, "projectId" TEXT, "folderPath" TEXT, "updatedAt" TEXT)');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('restructure-file-storage-v1', () => {
  it('moves a file to its new key and removes the old copy', async () => {
    addFile('f1', 'users/u1/_general/f1_map.png', 'map.png', 'map bytes');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(keyOf('f1')).toBe('_general/map.png');
    expect(read('_general/map.png')).toBe('map bytes');
    expect(fs.existsSync(path.join(filesDir, 'users'))).toBe(false);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('skips a file that cannot be copied and still moves the rest', async () => {
    addFile('good', 'users/u1/_general/good_map.png', 'map.png', 'map bytes');
    // A name no file system will take: over 255 bytes once made safe.
    addFile('long', 'users/u1/_general/long_x.txt', `${'x'.repeat(300)}.txt`, 'long bytes');
    // A directory where the file should be.
    addFile('dir', 'users/u1/_general/dir_notes.txt', 'notes.txt', null);
    fs.mkdirSync(path.join(filesDir, 'users/u1/_general/dir_notes.txt'), { recursive: true });

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.message).toContain('2 file(s) could not be moved');
    expect(keyOf('good')).toBe('_general/map.png');
    // The skipped rows keep their old keys, and the bytes are still there.
    expect(keyOf('long')).toBe('users/u1/_general/long_x.txt');
    expect(read('users/u1/_general/long_x.txt')).toBe('long bytes');
    expect(keyOf('dir')).toBe('users/u1/_general/dir_notes.txt');
  });

  it('reuses the copy a cut-off run left behind instead of copying again', async () => {
    addFile('f1', 'users/u1/_general/f1_map.png', 'map.png', 'map bytes');
    // The earlier run copied the file and died before repointing the row.
    fs.mkdirSync(path.join(filesDir, '_general'));
    fs.writeFileSync(path.join(filesDir, '_general/map.png'), 'map bytes');

    expect((await migration.run()).success).toBe(true);

    expect(keyOf('f1')).toBe('_general/map.png');
    expect(fs.readdirSync(path.join(filesDir, '_general'))).toEqual(['map.png']);
  });

  it('does not take over a same-named file that belongs to another row or differs', async () => {
    addFile('taken', '_general/map.png', 'map.png', 'map bytes');
    addFile('f1', 'users/u1/_general/f1_map.png', 'map.png', 'map bytes');
    addFile('f2', 'users/u1/_general/f2_chart.png', 'chart.png', 'new chart');
    fs.writeFileSync(path.join(filesDir, '_general/chart.png'), 'a different chart');

    expect((await migration.run()).success).toBe(true);

    expect(keyOf('taken')).toBe('_general/map.png');
    expect(keyOf('f1')).toBe('_general/map (2).png');
    expect(keyOf('f2')).toBe('_general/chart (2).png');
    expect(read('_general/chart.png')).toBe('a different chart');
    expect(read('_general/chart (2).png')).toBe('new chart');
  });

  it('repoints a row whose file is missing', async () => {
    addFile('gone', 'users/u1/_general/gone_map.png', 'map.png', null);

    expect((await migration.run()).success).toBe(true);
    expect(keyOf('gone')).toBe('_general/map.png');
  });

  it('has nothing to do without a files table, whatever directories exist', async () => {
    db.exec('DROP TABLE "files"');
    fs.mkdirSync(path.join(filesDir, 'users', 'someone'), { recursive: true });
    fs.mkdirSync(path.join(filesDir, 'document'));

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
