/**
 * @jest-environment node
 *
 * Integration tests for the reset-default-multi-character-prefill-v1
 * migration (#455): a stored `1` was written by the retired on-by-default
 * rule, so it is cleared to NULL, which resolves to the new default (off).
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'path';

function loadDriver() {
  try {
    return require(path.join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      '..',
      'packages',
      'quilltap',
      'node_modules',
      'better-sqlite3-multiple-ciphers'
    ));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      // Root package.json aliases better-sqlite3-multiple-ciphers as better-sqlite3, so
      // in CI (where only the root install runs) the driver lives at
      // <root>/node_modules/better-sqlite3. Require by absolute path so the jest
      // moduleNameMapper that mocks 'better-sqlite3' for the rest of the suite does
      // not intercept this load — we want the real native binding here.
      return require(path.join(__dirname, '..', '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}
const Database = loadDriver();
type DatabaseInstance = ReturnType<typeof Database>;

jest.mock('../../../../../migrations/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

jest.mock('../../../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

let testDb: DatabaseInstance = null as unknown as DatabaseInstance;

jest.mock('../../../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  sqliteTableExists: () => true,
  getSQLiteDatabase: () => testDb,
  getSQLiteTableColumns: (name: string) =>
    testDb.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>,
}));

function buildSchema(db: DatabaseInstance): void {
  db.exec(`CREATE TABLE "connection_profiles" (
    "id" TEXT PRIMARY KEY,
    "provider" TEXT,
    "multiCharacterPrefill" INTEGER
  )`);
}

function prefillOf(id: string): unknown {
  return (testDb.prepare('SELECT "multiCharacterPrefill" AS v FROM "connection_profiles" WHERE "id" = ?').get(id) as { v: unknown }).v;
}

describe('reset-default-multi-character-prefill-v1 (#455)', () => {
  beforeEach(() => {
    testDb = new Database(':memory:');
    buildSchema(testDb);
    const insert = testDb.prepare('INSERT INTO "connection_profiles" ("id", "provider", "multiCharacterPrefill") VALUES (?, ?, ?)');
    insert.run('wizard-nanogpt', 'NANOGPT', 1);
    insert.run('ticked-off', 'OPENAI', 0);
    insert.run('never-chose', 'OPENROUTER', null);
  });

  afterEach(() => testDb.close());

  it('runs when the column exists', async () => {
    const { resetDefaultMultiCharacterPrefillMigration } = await import('../../../../../migrations/scripts/reset-default-multi-character-prefill-v1');
    expect(await resetDefaultMultiCharacterPrefillMigration.shouldRun()).toBe(true);
  });

  it('turns a stored old-default 1 into "never chosen" and leaves 0 and NULL alone', async () => {
    const { resetDefaultMultiCharacterPrefillMigration } = await import('../../../../../migrations/scripts/reset-default-multi-character-prefill-v1');

    const result = await resetDefaultMultiCharacterPrefillMigration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(prefillOf('wizard-nanogpt')).toBeNull();
    expect(prefillOf('ticked-off')).toBe(0);
    expect(prefillOf('never-chose')).toBeNull();
  });
});
