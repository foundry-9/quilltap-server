/**
 * create-outfit-presets-and-archive-v1 (#738): the gate looks at the table
 * and at wardrobe_items.archivedAt, and stands down once both tables have
 * been retired.
 *
 * Guards: migrations/scripts/create-outfit-presets-and-archive.ts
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

import { createOutfitPresetsAndArchiveMigration as migration } from '../../../migrations/scripts/create-outfit-presets-and-archive';

function tableExists(name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

describe('create-outfit-presets-and-archive-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY)');
    db.exec('CREATE TABLE "wardrobe_items" ("id" TEXT PRIMARY KEY)');
  });

  it('creates the table and adds archivedAt', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(tableExists('outfit_presets')).toBe(true);
    expect(columns('wardrobe_items')).toContain('archivedAt');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('finishes a run that was cut off after the table was created', async () => {
    db.exec('CREATE TABLE "outfit_presets" ("id" TEXT PRIMARY KEY, "characterId" TEXT)');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(columns('wardrobe_items')).toContain('archivedAt');
  });

  it('stands down once the tables have been retired', async () => {
    db.exec('DROP TABLE "wardrobe_items"');
    db.exec('CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run('drop-outfit-presets-table-v1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
