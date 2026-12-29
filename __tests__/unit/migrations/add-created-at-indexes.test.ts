/**
 * add-created-at-indexes-v1: the `idx_<table>_createdAt` indexes of the main
 * database, most of which an instance had only once a repository had been
 * used. It creates the ones that are missing on the tables that exist, and
 * touches nothing else.
 *
 * Guards: migrations/scripts/add-created-at-indexes-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
  };
});

import {
  CREATED_AT_INDEX_TABLES,
  addCreatedAtIndexesMigration as migration,
} from '../../../migrations/scripts/add-created-at-indexes-v1';
import { applySchema, describeSchema, type SchemaSnapshot } from '../../../migrations/bootstrap/schema-snapshot';
import { reportProgress } from '../../../migrations/lib/progress';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const SNAPSHOT: SchemaSnapshot = require('../../../migrations/bootstrap/current-schema.generated.json');

const CREATED_AT_INDEX = /^idx_\w+_createdAt$/;

/**
 * The eight that some migration of its own made: the 2.8 schema's three, the
 * wear ledger's, the annotations', and those of the tables that
 * `normalize-upgraded-schema-v1` rebuilt.
 */
const MADE_BY_A_MIGRATION = [
  'characters',
  'chats',
  'chat_messages',
  'wardrobe_wear_stats',
  'conversation_annotations',
  'memories',
  'conversation_chunks',
  'terminal_sessions',
];

let db: any;

function indexes(): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter((name) => CREATED_AT_INDEX.test(name))
    .sort();
}

function dropAllBut(kept: string[]): void {
  for (const name of indexes()) {
    if (!kept.includes(name.slice('idx_'.length, -'_createdAt'.length))) db.exec(`DROP INDEX "${name}"`);
  }
}

beforeEach(() => {
  jest.mocked(reportProgress).mockClear();
  db = new Database(':memory:');
  applySchema(db, SNAPSHOT.databases.main);
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

describe('add-created-at-indexes-v1', () => {
  it('lists every createdAt index of the main database, and no other', () => {
    const inSnapshot = SNAPSHOT.databases.main.objects
      .filter((object) => object.type === 'index' && CREATED_AT_INDEX.test(object.name))
      .map((object) => object.table);
    expect([...CREATED_AT_INDEX_TABLES].sort()).toEqual(inSnapshot.sort());
    expect(new Set(CREATED_AT_INDEX_TABLES).size).toBe(35);
  });

  it('gives a database with 8 of the 35 the other 27, spelled as a new instance has them, and changes no row', async () => {
    const complete = describeSchema(db, 'main');
    dropAllBut(MADE_BY_A_MIGRATION);
    expect(indexes()).toHaveLength(8);
    db.prepare(`INSERT INTO "tags" ("id", "userId", "name", "nameLower", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)`).run(
      't1', 'u1', 'Zeppelins', 'zeppelins', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z',
    );
    const rows = () => db.prepare(`SELECT * FROM "tags"`).all();
    const rowsBefore = rows();

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 27 });
    expect(describeSchema(db, 'main')).toEqual(complete);
    expect(rows()).toEqual(rowsBefore);
    expect(jest.mocked(reportProgress).mock.calls.at(-1)).toEqual([27, 27, 'indexes']);
  });

  it('has nothing to do a second time', async () => {
    dropAllBut([]);
    await migration.run();
    const before = describeSchema(db, 'main');

    await expect(migration.shouldRun()).resolves.toBe(false);
    await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 0 });
    expect(describeSchema(db, 'main')).toEqual(before);
  });

  it('passes over a table that is missing, and one without the column', async () => {
    db.exec(`DROP TABLE "tags"`);
    db.exec(`DROP TABLE "plugin_configs"`);
    db.exec(`CREATE TABLE "plugin_configs" ("id" TEXT PRIMARY KEY)`);
    await expect(migration.shouldRun()).resolves.toBe(false);

    db.exec(`DROP INDEX "idx_memories_createdAt"`);
    await expect(migration.shouldRun()).resolves.toBe(true);
    await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 1 });
    expect(indexes()).toHaveLength(33);
    expect(indexes()).toContain('idx_memories_createdAt');
  });

  it('has nothing to do on an empty database', async () => {
    db.close();
    db = new Database(':memory:');
    (global as Record<string, unknown>).__testMainDb = db;
    await expect(migration.shouldRun()).resolves.toBe(false);
    await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 0 });
  });

  it('keeps what it made when one index fails, does not stop the start, and finishes next time', async () => {
    dropAllBut([]);
    // SQLite refuses an index whose name a table has.
    db.exec(`CREATE TABLE "idx_memories_createdAt" ("id" TEXT)`);

    const failed = await migration.run();

    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/idx_memories_createdAt/);
    expect(failed.itemsAffected).toBe(CREATED_AT_INDEX_TABLES.indexOf('memories'));
    expect(indexes()).toHaveLength(failed.itemsAffected);
    expect(migration.resumable).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(true);

    db.exec(`DROP TABLE "idx_memories_createdAt"`);
    await expect(migration.run()).resolves.toMatchObject({ success: true, itemsAffected: 35 - failed.itemsAffected });
    expect(indexes()).toHaveLength(35);
  });
});
