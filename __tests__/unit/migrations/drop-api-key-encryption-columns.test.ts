/**
 * drop-api-key-encryption-columns-v1 (#723), against a real 3.1-shaped
 * `api_keys` table.
 *
 * The keys are decrypted before the columns that decrypt them are dropped,
 * in one transaction. A key that cannot be decrypted is kept with its parts.
 *
 * Guards: migrations/scripts/drop-api-key-encryption-columns.ts,
 *         migrations/lib/legacy-api-key-crypto.ts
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

import { dropApiKeyEncryptionColumnsMigration as migration } from '../../../migrations/scripts/drop-api-key-encryption-columns';
import {
  SINGLE_USER_ID,
  encryptLegacyApiKey,
  findLegacyUserIds,
  unpackLegacyKeyParts,
} from '../../../migrations/lib/legacy-api-key-crypto';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const OLD_USER = '11111111-2222-3333-4444-555555555555';
const STRANGER = '99999999-8888-7777-6666-555555555555';

let filesDir: string;
let db: any;
let savedPepper: string | undefined;

function addEncryptedKey(id: string, apiKey: string, encryptedFor: string, rowUserId = SINGLE_USER_ID): void {
  const parts = encryptLegacyApiKey(apiKey, encryptedFor);
  db.prepare(
    'INSERT INTO api_keys (id, userId, provider, label, ciphertext, iv, authTag) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, rowUserId, 'OPENAI', `Label ${id}`, parts.ciphertext, parts.iv, parts.authTag);
}

function columns(): string[] {
  return (db.prepare('PRAGMA table_info("api_keys")').all() as Array<{ name: string }>).map((c) => c.name);
}

function keyValue(id: string): string | undefined {
  return (db.prepare('SELECT key_value FROM api_keys WHERE id = ?').get(id) as { key_value: string } | undefined)
    ?.key_value;
}

beforeEach(() => {
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  process.env.ENCRYPTION_MASTER_PEPPER = Buffer.from('a test pepper, not a real one').toString('base64');
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-api-key-migration-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  (global as Record<string, unknown>).__quilltapMigrationWarnings = undefined;
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`
    CREATE TABLE "api_keys" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "provider" TEXT, "label" TEXT,
      "ciphertext" TEXT NOT NULL, "iv" TEXT NOT NULL, "authTag" TEXT NOT NULL,
      "createdAt" TEXT, "updatedAt" TEXT
    )
  `);
});

afterEach(() => {
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('drop-api-key-encryption-columns-v1', () => {
  it('leaves each key decrypted in key_value and drops the three columns', async () => {
    addEncryptedKey('k1', 'sk-test-0123456789', SINGLE_USER_ID);
    // 40 hex characters: a key nothing can tell from ciphertext by its look.
    addEncryptedKey('k2', '0123456789abcdef0123456789abcdef01234567', SINGLE_USER_ID);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns()).toEqual(expect.arrayContaining(['key_value']));
    expect(columns()).not.toEqual(expect.arrayContaining(['ciphertext']));
    expect(columns()).not.toContain('iv');
    expect(columns()).not.toContain('authTag');
    expect(keyValue('k1')).toBe('sk-test-0123456789');
    expect(keyValue('k2')).toBe('0123456789abcdef0123456789abcdef01234567');
    expect((global as Record<string, unknown>).__quilltapMigrationWarnings).toBeUndefined();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('decrypts a key encrypted under the row\'s own user id or a legacy user directory', async () => {
    addEncryptedKey('own', 'sk-own-user', OLD_USER, OLD_USER);
    fs.mkdirSync(path.join(filesDir, 'users', STRANGER), { recursive: true });
    addEncryptedKey('dir', 'sk-from-directory', STRANGER);
    expect(findLegacyUserIds()).toEqual([STRANGER]);

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(keyValue('own')).toBe('sk-own-user');
    expect(keyValue('dir')).toBe('sk-from-directory');
  });

  it('keeps a key it cannot decrypt, with its parts, and tells the user', async () => {
    addEncryptedKey('good', 'sk-good', SINGLE_USER_ID);
    addEncryptedKey('lost', 'sk-lost', STRANGER);
    const original = db.prepare('SELECT ciphertext, iv, authTag FROM api_keys WHERE id = ?').get('lost');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM api_keys').get().n).toBe(2);
    expect(keyValue('good')).toBe('sk-good');
    expect(unpackLegacyKeyParts(keyValue('lost'))).toEqual(original);
    const warnings = (global as Record<string, unknown>).__quilltapMigrationWarnings as string[];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('OPENAI/Label lost');
  });

  it('refuses to drop the columns when the pepper is not set', async () => {
    addEncryptedKey('k1', 'sk-test', SINGLE_USER_ID);
    delete process.env.ENCRYPTION_MASTER_PEPPER;

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns()).toEqual(expect.arrayContaining(['ciphertext', 'iv', 'authTag']));
  });

  it('finishes a rename an earlier build left before its drops', async () => {
    addEncryptedKey('k1', 'sk-half-done', SINGLE_USER_ID);
    db.exec('ALTER TABLE api_keys RENAME COLUMN ciphertext TO key_value');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(keyValue('k1')).toBe('sk-half-done');
    expect(columns()).not.toContain('iv');
  });

  it('changes nothing when a step fails', async () => {
    addEncryptedKey('k1', 'sk-test', SINGLE_USER_ID);
    const before = db.prepare('SELECT ciphertext FROM api_keys WHERE id = ?').get('k1').ciphertext;
    // A view naming `iv` makes the DROP COLUMN fail after the decrypt and the rename.
    db.exec('CREATE VIEW "api_key_ivs" AS SELECT id, iv FROM api_keys');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns()).toEqual(expect.arrayContaining(['ciphertext', 'iv', 'authTag']));
    expect(db.prepare('SELECT ciphertext FROM api_keys WHERE id = ?').get('k1').ciphertext).toBe(before);
  });
});
