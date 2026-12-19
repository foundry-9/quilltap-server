/**
 * reencrypt-api-keys-v1, against a real database.
 *
 * `shouldRun` must not name the pre-3.2 encryption columns on a table that
 * no longer has them (#744: it threw "no such column" at every start), and
 * the old user ids come from this instance's own files directory (#736).
 *
 * Guards: migrations/scripts/reencrypt-api-keys.ts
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
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!mainDb().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table),
    ),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

jest.mock('../../../lib/paths', () => ({
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

import { reencryptApiKeysMigration as migration } from '../../../migrations/scripts/reencrypt-api-keys';
import {
  SINGLE_USER_ID,
  encryptLegacyApiKey,
  tryDecryptLegacyApiKey,
} from '../../../migrations/lib/legacy-api-key-crypto';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const OLD_USER = '11111111-2222-3333-4444-555555555555';

let filesDir: string;
let db: any;
let savedPepper: string | undefined;

function createLegacyTable(): void {
  db.exec(`
    CREATE TABLE "api_keys" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "provider" TEXT, "label" TEXT,
      "ciphertext" TEXT NOT NULL, "iv" TEXT NOT NULL, "authTag" TEXT NOT NULL, "updatedAt" TEXT
    )
  `);
}

function addEncryptedKey(id: string, apiKey: string, encryptedFor: string): void {
  const parts = encryptLegacyApiKey(apiKey, encryptedFor);
  db.prepare(
    'INSERT INTO api_keys (id, userId, provider, label, ciphertext, iv, authTag) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, SINGLE_USER_ID, 'OPENAI', id, parts.ciphertext, parts.iv, parts.authTag);
}

beforeEach(() => {
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  process.env.ENCRYPTION_MASTER_PEPPER = Buffer.from('a test pepper, not a real one').toString('base64');
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-api-key-reencrypt-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('reencrypt-api-keys-v1', () => {
  it('answers false, without throwing, on the current api_keys shape (#744)', async () => {
    db.exec('CREATE TABLE "api_keys" ("id" TEXT PRIMARY KEY, "provider" TEXT, "label" TEXT, "key_value" TEXT)');
    db.prepare('INSERT INTO api_keys (id, provider, label, key_value) VALUES (?, ?, ?, ?)').run('k', 'OPENAI', 'k', 'sk-x');
    fs.mkdirSync(path.join(filesDir, 'users', OLD_USER), { recursive: true });

    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
  });

  it('answers false when this instance has no legacy user directory', async () => {
    createLegacyTable();
    addEncryptedKey('k', 'sk-old', OLD_USER);

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('re-encrypts a key held under a legacy user of this instance', async () => {
    createLegacyTable();
    addEncryptedKey('old', 'sk-old', OLD_USER);
    addEncryptedKey('current', 'sk-current', SINGLE_USER_ID);
    fs.mkdirSync(path.join(filesDir, 'users', OLD_USER), { recursive: true });

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    const row = db.prepare('SELECT ciphertext, iv, authTag FROM api_keys WHERE id = ?').get('old');
    expect(tryDecryptLegacyApiKey(row, SINGLE_USER_ID)).toBe('sk-old');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
