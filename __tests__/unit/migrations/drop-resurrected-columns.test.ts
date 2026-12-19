/**
 * drop-resurrected-columns-v1 (#767): characters and chats columns that an
 * add-column migration put back after their drop are dropped again when they
 * hold only NULL or their add-column default; a column holding anything
 * else, or one whose first drop is not recorded, is left alone.
 *
 * Guards: migrations/scripts/drop-resurrected-columns-v1.ts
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
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

import { dropResurrectedColumnsMigration as migration } from '../../../migrations/scripts/drop-resurrected-columns-v1';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const CUTOVER = 'cutover-characters-to-vault-v1';
const RENDERED_DROP = 'drop-chat-rendered-markdown-v1';

let db: any;

/** The tables as an upgraded instance holds them: the current columns plus the ones that came back. */
function createUpgradedTables(): void {
  db.exec(`CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "createdAt" TEXT NOT NULL)`);
  db.exec(`CREATE INDEX "idx_characters_createdAt" ON "characters" ("createdAt" DESC)`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "aliases" TEXT DEFAULT '[]'`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "pronouns" TEXT DEFAULT NULL`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "clothingRecords" TEXT DEFAULT '[]'`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "readPropertiesFromDocumentStore" INTEGER DEFAULT NULL`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "identity" TEXT`);
  db.exec(`ALTER TABLE "characters" ADD COLUMN "manifesto" TEXT`);
  db.exec(`CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "title" TEXT)`);
  db.exec(`ALTER TABLE "chats" ADD COLUMN "renderedMarkdown" TEXT DEFAULT NULL`);
  // Rows created since the columns came back hold their defaults.
  db.prepare(`INSERT INTO "characters" ("id", "name", "createdAt") VALUES (?, ?, ?)`).run('c1', 'Mirabel Quince', '2026-01-01');
  db.prepare(`INSERT INTO "characters" ("id", "name", "createdAt") VALUES (?, ?, ?)`).run('c2', 'Ottoline Fairweather', '2026-01-02');
  db.prepare(`INSERT INTO "chats" ("id", "title") VALUES (?, ?)`).run('h1', 'A wet afternoon');
}

function record(id: string): void {
  db.prepare(`INSERT INTO "migrations_state" ("id") VALUES (?)`).run(id);
}

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)`);
});

afterEach(() => {
  db.close();
});

describe('drop-resurrected-columns-v1', () => {
  it('runs after both first drops', () => {
    expect(migration.dependsOn).toEqual(expect.arrayContaining([CUTOVER, RENDERED_DROP]));
    expect(migration.skipMeansNotYet).toBe(true);
  });

  it('waits while the first drops are not recorded, leaving the real columns to them', async () => {
    createUpgradedTables();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('drops every column that came back holding only its default, and nothing else', async () => {
    createUpgradedTables();
    record(CUTOVER);
    record(RENDERED_DROP);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(7);
    expect(columns('characters')).toEqual(['id', 'name', 'createdAt']);
    expect(columns('chats')).toEqual(['id', 'title']);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "characters"`).get().n).toBe(2);
  });

  it('changes nothing when run a second time', async () => {
    createUpgradedTables();
    record(CUTOVER);
    record(RENDERED_DROP);
    await migration.run();
    const schema = () => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all();
    const before = schema();

    const second = await migration.run();

    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(schema()).toEqual(before);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "characters"`).get().n).toBe(2);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM "chats"`).get().n).toBe(1);
  });

  it('waits for every first drop, and drops only the columns whose first drop is recorded', async () => {
    createUpgradedTables();
    record(RENDERED_DROP);

    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();

    expect(result.itemsAffected).toBe(1);
    expect(columns('chats')).toEqual(['id', 'title']);
    expect(columns('characters')).toContain('aliases');
  });

  it('leaves a column holding a value other than its default alone', async () => {
    createUpgradedTables();
    record(CUTOVER);
    record(RENDERED_DROP);
    db.prepare(`UPDATE "characters" SET "aliases" = ? WHERE "id" = 'c1'`).run('["Mira"]');
    db.prepare(`UPDATE "chats" SET "renderedMarkdown" = ? WHERE "id" = 'h1'`).run('# A wet afternoon');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(5);
    expect(columns('characters')).toEqual(['id', 'name', 'createdAt', 'aliases']);
    expect(columns('chats')).toContain('renderedMarkdown');
    expect(db.prepare(`SELECT "aliases" FROM "characters" WHERE "id" = 'c1'`).get().aliases).toBe('["Mira"]');
  });

  it('records a database where the columns stayed dropped without doing anything', async () => {
    db.exec(`CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL)`);
    db.exec(`CREATE TABLE "chats" ("id" TEXT PRIMARY KEY)`);
    record(CUTOVER);
    record(RENDERED_DROP);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(columns('characters')).toEqual(['id', 'name']);
  });
});
