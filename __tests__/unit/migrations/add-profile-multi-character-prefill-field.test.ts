/**
 * add-profile-multi-character-prefill-field-v1 (#738): the column and the
 * backfill that turns the prefill off for Anthropic profiles land together
 * or not at all.
 *
 * Guards: migrations/scripts/add-profile-multi-character-prefill-field.ts
 */

import path from 'path';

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
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
    addColumnIfMissing: jest.fn((table: string, column: string, ddl: string) => {
      if (actual.columnExists(mainDb(), table, column)) return false;
      mainDb().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${ddl}`);
      return true;
    }),
  };
});

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

/** Make every UPDATE of a table fail, standing in for a crash between the add and the backfill. */
function refuseUpdates(table: string): void {
  db.exec(`
    CREATE TRIGGER "refuse_update_${table}" BEFORE UPDATE ON "${table}"
    BEGIN SELECT RAISE(ABORT, 'update refused'); END;
  `);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

import { addProfileMultiCharacterPrefillFieldMigration as migration } from '../../../migrations/scripts/add-profile-multi-character-prefill-field';

function prefillOf(id: string): number {
  return (db.prepare('SELECT multiCharacterPrefill FROM connection_profiles WHERE id = ?').get(id) as { multiCharacterPrefill: number }).multiCharacterPrefill;
}

describe('add-profile-multi-character-prefill-field-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "connection_profiles" ("id" TEXT PRIMARY KEY, "provider" TEXT)');
    db.prepare('INSERT INTO connection_profiles (id, provider) VALUES (?, ?)').run('a', 'ANTHROPIC');
    db.prepare('INSERT INTO connection_profiles (id, provider) VALUES (?, ?)').run('b', 'OLLAMA');
  });

  it('adds the column, off for Anthropic and on for the rest', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(prefillOf('a')).toBe(0);
    expect(prefillOf('b')).toBe(1);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('adds nothing when the backfill fails, so the next start does both', async () => {
    refuseUpdates('connection_profiles');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('connection_profiles')).not.toContain('multiCharacterPrefill');
    await expect(migration.shouldRun()).resolves.toBe(true);

    db.exec('DROP TRIGGER "refuse_update_connection_profiles"');
    expect((await migration.run()).success).toBe(true);
    expect(prefillOf('a')).toBe(0);
  });
});
