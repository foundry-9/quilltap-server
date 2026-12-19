/**
 * decrypt-api-key-values-v1 (#722), against a real current-shape `api_keys`
 * table. The pass decrypts a key held as packed encrypted parts and nothing
 * else: it never deletes a key, and never judges a value by how it looks.
 *
 * Guards: migrations/scripts/decrypt-api-key-values.ts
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

import { decryptApiKeyValuesMigration as migration } from '../../../migrations/scripts/decrypt-api-key-values';
import {
  SINGLE_USER_ID,
  encryptLegacyApiKey,
  packLegacyKeyParts,
} from '../../../migrations/lib/legacy-api-key-crypto';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STRANGER = '99999999-8888-7777-6666-555555555555';
const HEX_KEY = '0123456789abcdef0123456789abcdef01234567';

let filesDir: string;
let db: any;
let savedPepper: string | undefined;

function addKey(id: string, keyValue: string): void {
  db.prepare('INSERT INTO api_keys (id, userId, provider, label, key_value) VALUES (?, ?, ?, ?, ?)').run(
    id, SINGLE_USER_ID, 'SERPER', `Label ${id}`, keyValue,
  );
}

function keyValue(id: string): string | undefined {
  return (db.prepare('SELECT key_value FROM api_keys WHERE id = ?').get(id) as { key_value: string } | undefined)
    ?.key_value;
}

beforeEach(() => {
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  process.env.ENCRYPTION_MASTER_PEPPER = Buffer.from('a test pepper, not a real one').toString('base64');
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-api-key-decrypt-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`
    CREATE TABLE "api_keys" (
      "id" TEXT PRIMARY KEY, "userId" TEXT, "provider" TEXT, "label" TEXT,
      "key_value" TEXT NOT NULL, "createdAt" TEXT, "updatedAt" TEXT
    )
  `);
});

afterEach(() => {
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('decrypt-api-key-values-v1', () => {
  it('has nothing to do with a hex-only API key, and leaves it if run anyway (#722)', async () => {
    addKey('hex', HEX_KEY);
    addKey('plain', 'sk-ordinary');
    addKey('empty', '');

    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(keyValue('hex')).toBe(HEX_KEY);
    expect(keyValue('plain')).toBe('sk-ordinary');
    expect(keyValue('empty')).toBe('');
    expect(db.prepare('SELECT COUNT(*) AS n FROM api_keys').get().n).toBe(3);
  });

  it('decrypts a key held as packed parts', async () => {
    addKey('packed', packLegacyKeyParts(encryptLegacyApiKey('sk-recovered', SINGLE_USER_ID)));
    addKey('hex', HEX_KEY);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(keyValue('packed')).toBe('sk-recovered');
    expect(keyValue('hex')).toBe(HEX_KEY);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('keeps packed parts it still cannot decrypt', async () => {
    const packed = packLegacyKeyParts(encryptLegacyApiKey('sk-lost', STRANGER));
    addKey('lost', packed);

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(keyValue('lost')).toBe(packed);
  });

  it('decrypts with a user directory of this instance', async () => {
    fs.mkdirSync(path.join(filesDir, 'users', STRANGER), { recursive: true });
    addKey('dir', packLegacyKeyParts(encryptLegacyApiKey('sk-from-directory', STRANGER)));

    await migration.run();

    expect(keyValue('dir')).toBe('sk-from-directory');
  });

  it('leaves a JSON value that is not packed parts alone', async () => {
    const serviceAccount = JSON.stringify({ type: 'service_account', private_key: 'abc' });
    addKey('json', serviceAccount);

    await expect(migration.shouldRun()).resolves.toBe(false);
    await migration.run();

    expect(keyValue('json')).toBe(serviceAccount);
  });
});
