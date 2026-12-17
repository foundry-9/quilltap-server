/**
 * migrate-legacy-jsonl-files-v1 (#735): one unusable line in the legacy
 * files.jsonl is skipped or repaired, not a start-up failure, and a row is
 * never written ahead of its bytes.
 *
 * Guards: migrations/scripts/migrate-legacy-jsonl-files.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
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

import { migrateLegacyJsonlFilesMigration as migration } from '../../../migrations/scripts/migrate-legacy-jsonl-files';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let tmpDir: string;
let filesDir: string;
let legacyDir: string;
let db: any;
let cwdSpy: jest.SpyInstance;

function writeJsonl(lines: unknown[]): void {
  fs.writeFileSync(
    path.join(legacyDir, 'files.jsonl'),
    lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n'
  );
}

function writeLegacyBytes(name: string, bytes: string): void {
  fs.writeFileSync(path.join(legacyDir, 'storage', name), bytes);
}

function row(id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT userId, originalFilename, mimeType, size, storageKey FROM files WHERE id = ?').get(id);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-jsonl-'));
  filesDir = path.join(tmpDir, 'files');
  legacyDir = path.join(tmpDir, 'cwd', 'public', 'data', 'files');
  fs.mkdirSync(filesDir);
  fs.mkdirSync(path.join(legacyDir, 'storage'), { recursive: true });
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(path.join(tmpDir, 'cwd'));

  db = new Database(':memory:');
  db.exec(`CREATE TABLE "files" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "sha256" TEXT NOT NULL, "originalFilename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL, "size" INTEGER NOT NULL, "width" INTEGER, "height" INTEGER, "isPlainText" INTEGER,
    "linkedTo" TEXT, "source" TEXT NOT NULL, "category" TEXT NOT NULL, "generationPrompt" TEXT,
    "generationModel" TEXT, "generationRevisedPrompt" TEXT, "description" TEXT, "tags" TEXT, "projectId" TEXT,
    "folderPath" TEXT, "storageKey" TEXT, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  )`);
  db.exec('CREATE TABLE "users" ("id" TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO users (id) VALUES (?)').run('the-user');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  cwdSpy.mockRestore();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migrate-legacy-jsonl-files-v1', () => {
  it('imports an entry and copies its bytes', async () => {
    writeJsonl([{ id: 'f1', userId: 'u1', originalFilename: 'map.png', mimeType: 'image/png', size: 9 }]);
    writeLegacyBytes('f1.png', 'map bytes');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(row('f1')).toEqual({ userId: 'u1', originalFilename: 'map.png', mimeType: 'image/png', size: 9, storageKey: 'users/u1/files/f1.png' });
    expect(fs.readFileSync(path.join(filesDir, 'users/u1/files/f1.png'), 'utf-8')).toBe('map bytes');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('fills in what a damaged entry lacks and skips lines that are not entries', async () => {
    writeJsonl([
      { id: 'good', userId: 'u1', originalFilename: 'map.png', mimeType: 'image/png', size: 9 },
      { id: 'bare' },
      'null',
      '42',
      '{not json',
      { userId: 'u1', originalFilename: 'no-id.png' },
    ]);
    writeLegacyBytes('good.png', 'map bytes');
    writeLegacyBytes('bare', 'bare bytes!');

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(row('good')).toBeDefined();
    // The owner is the instance's only user; the size is that of the bytes.
    expect(row('bare')).toEqual({
      userId: 'the-user',
      originalFilename: 'bare',
      mimeType: 'application/octet-stream',
      size: 11,
      storageKey: 'users/the-user/files/bare',
    });
    expect(fs.readFileSync(path.join(filesDir, 'users/the-user/files/bare'), 'utf-8')).toBe('bare bytes!');
  });

  it('skips an entry with no owner when the instance has no single user', async () => {
    db.prepare('INSERT INTO users (id) VALUES (?)').run('another-user');
    writeJsonl([{ id: 'bare', originalFilename: 'a.txt', mimeType: 'text/plain', size: 1 }]);

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('skipped 1 unusable');
    expect(row('bare')).toBeUndefined();
  });

  it('writes no row when the bytes cannot be copied', async () => {
    writeJsonl([{ id: 'f1', userId: 'u1', originalFilename: 'map.png', mimeType: 'image/png', size: 9 }]);
    writeLegacyBytes('f1.png', 'map bytes');
    // Something that is not a directory sits where the target directory must go.
    fs.writeFileSync(path.join(filesDir, 'users'), 'in the way');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('skipped 1 unusable');
    expect(row('f1')).toBeUndefined();
  });
});
