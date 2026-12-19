/**
 * migrate-clothing-records-to-wardrobe-v1 (#735): one unusable element in a
 * character's clothingRecords is skipped, not a start-up failure.
 *
 * Guards: migrations/scripts/migrate-clothing-records-to-wardrobe.ts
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

import { migrateClothingRecordsToWardrobeMigration as migration } from '../../../migrations/scripts/migrate-clothing-records-to-wardrobe';

function items(): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT characterId, title, description, appropriateness, isDefault, migratedFromClothingRecordId FROM wardrobe_items ORDER BY characterId, title')
    .all();
}

describe('migrate-clothing-records-to-wardrobe-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "clothingRecords" TEXT)');
    db.exec(`CREATE TABLE "wardrobe_items" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT NOT NULL, "description" TEXT,
      "types" TEXT NOT NULL, "appropriateness" TEXT, "isDefault" INTEGER DEFAULT 0,
      "migratedFromClothingRecordId" TEXT, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    )`);
  });

  function addCharacter(id: string, records: unknown): void {
    db.prepare('INSERT INTO characters (id, clothingRecords) VALUES (?, ?)').run(id, typeof records === 'string' ? records : JSON.stringify(records));
  }

  it('migrates each record, the first as the default', async () => {
    addCharacter('c1', [
      { id: 'r1', name: 'Travelling coat', description: 'Grey wool', usageContext: 'outdoors' },
      { id: 'r2', name: 'Evening dress' },
    ]);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(items()).toEqual([
      { characterId: 'c1', title: 'Evening dress', description: null, appropriateness: null, isDefault: 0, migratedFromClothingRecordId: 'r2' },
      { characterId: 'c1', title: 'Travelling coat', description: 'Grey wool', appropriateness: 'outdoors', isDefault: 1, migratedFromClothingRecordId: 'r1' },
    ]);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('skips unusable records and still migrates the good ones', async () => {
    addCharacter('c1', [null, 'a string', { id: 'empty' }, { id: 'r1', name: 'Travelling coat' }]);
    addCharacter('c2', [{ id: 'r2', description: 'A patched apron' }]);
    addCharacter('c3', '{not json');
    addCharacter('c4', { not: 'an array' });

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(result.message).toContain('skipped 3 unusable record(s)');
    expect(items()).toEqual([
      // The first usable record is the default, whatever came before it.
      { characterId: 'c1', title: 'Travelling coat', description: null, appropriateness: null, isDefault: 1, migratedFromClothingRecordId: 'r1' },
      // A description without a name is kept under a stand-in title.
      { characterId: 'c2', title: 'Untitled outfit', description: 'A patched apron', appropriateness: null, isDefault: 1, migratedFromClothingRecordId: 'r2' },
    ]);
  });
});
