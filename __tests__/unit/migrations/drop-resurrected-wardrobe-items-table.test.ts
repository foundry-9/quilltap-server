/**
 * drop-resurrected-wardrobe-items-table-v1 (#766): an empty wardrobe_items
 * table that a lazy table ensure re-created after drop-wardrobe-items-table-v1
 * is dropped again; one with rows, or one whose original drop has not run, is
 * left alone.
 *
 * Guards: migrations/scripts/drop-resurrected-wardrobe-items-table-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
  };
});

import { dropResurrectedWardrobeItemsTableMigration as migration } from '../../../migrations/scripts/drop-resurrected-wardrobe-items-table-v1';
import { removeWardrobeItemsSnapshotMigration } from '../../../migrations/scripts/remove-wardrobe-items-snapshot-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

/** The table as the lazy ensure left it: the generated createdAt index beside the autoindex. */
function createResurrectedTable(): void {
  db.exec(`CREATE TABLE "wardrobe_items" (
    "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX "idx_wardrobe_items_createdAt" ON "wardrobe_items"("createdAt")`);
}

function recordOriginalDrop(): void {
  db.prepare(`INSERT INTO "migrations_state" ("id") VALUES (?)`).run('drop-wardrobe-items-table-v1');
}

function wardrobeObjects(): string[] {
  return (
    db.prepare(`SELECT name FROM sqlite_master WHERE tbl_name = 'wardrobe_items' ORDER BY name`).all() as Array<{
      name: string;
    }>
  ).map((r) => r.name);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)`);
});

afterEach(() => {
  db.close();
});

describe('drop-resurrected-wardrobe-items-table-v1', () => {
  it('runs after the original drop, and the snapshot removal runs after it', () => {
    expect(migration.dependsOn).toContain('drop-wardrobe-items-table-v1');
    expect(migration.skipMeansNotYet).toBe(true);
    expect(removeWardrobeItemsSnapshotMigration.dependsOn).toContain(migration.id);
  });

  it('waits while the original drop is not recorded, leaving the real table to it', async () => {
    createResurrectedTable();
    await expect(migration.shouldRun()).resolves.toBe(false);
    expect(wardrobeObjects()).toContain('wardrobe_items');
  });

  it('drops an empty table that came back after the recorded drop, with its indexes', async () => {
    createResurrectedTable();
    recordOriginalDrop();
    expect(wardrobeObjects()).toEqual(['idx_wardrobe_items_createdAt', 'sqlite_autoindex_wardrobe_items_1', 'wardrobe_items']);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(wardrobeObjects()).toEqual([]);
  });

  it('changes nothing when run a second time', async () => {
    createResurrectedTable();
    recordOriginalDrop();
    await migration.run();
    const schema = () => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all();
    const before = schema();

    const second = await migration.run();

    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(schema()).toEqual(before);
    expect(wardrobeObjects()).toEqual([]);
  });

  it('lets the snapshot removal stop waiting once the table is gone', async () => {
    createResurrectedTable();
    recordOriginalDrop();
    await expect(removeWardrobeItemsSnapshotMigration.shouldRun()).resolves.toBe(false);

    await migration.run();

    await expect(removeWardrobeItemsSnapshotMigration.shouldRun()).resolves.toBe(true);
  });

  it('leaves a table that holds rows alone', async () => {
    createResurrectedTable();
    recordOriginalDrop();
    db.prepare(
      `INSERT INTO "wardrobe_items" ("id", "characterId", "title", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?)`,
    ).run('w1', 'c1', 'Opera cloak', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "wardrobe_items"`).get().n).toBe(1);
  });

  it('records a database whose table stayed dropped without doing anything', async () => {
    recordOriginalDrop();

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(wardrobeObjects()).toEqual([]);
  });
});
