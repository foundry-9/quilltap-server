/**
 * @jest-environment node
 *
 * repair-duplicate-default-profiles-v1 (#512) — per profile table and per
 * user, keeps the default the server's `findDefault` returns and clears the
 * rest. Real SQLite, with each table's real index set created in the real
 * order: on `connection_profiles` the later unique name index can win the
 * plan, and then `findDefault` returns the default whose name sorts first,
 * not the lowest rowid — the case this migration must not get wrong.
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const columnExists = (table: string, column: string) =>
    db()
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .some((c: { name: string }) => c.name === column);
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn(columnExists),
  };
});

import {
  PROFILE_TABLES,
  repairDuplicateDefaultProfilesMigration as migration,
} from '../../../migrations/scripts/repair-duplicate-default-profiles-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';
import { buildSelectQuery } from '@/lib/database/backends/sqlite/query-translator';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

/**
 * The tables and indexes as DDL.md has them, in the order a real database got
 * them. The full column list matters: without statistics SQLite weighs an
 * index against the table's row width, and on the real (wide)
 * `connection_profiles` row the later unique name index wins the plan.
 */
const TABLE_DDL: Record<(typeof PROFILE_TABLES)[number], string> = {
  connection_profiles: `CREATE TABLE "connection_profiles" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL,
    "apiKeyId" TEXT, "baseUrl" TEXT, "modelName" TEXT NOT NULL, "parameters" TEXT DEFAULT '{}',
    "isDefault" INTEGER DEFAULT 0, "isCheap" INTEGER DEFAULT 0, "allowWebSearch" INTEGER DEFAULT 0,
    "useNativeWebSearch" INTEGER DEFAULT 0, "tags" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL, "isDangerousCompatible" INTEGER DEFAULT 0, "allowToolUse" INTEGER DEFAULT 1,
    "sortIndex" INTEGER DEFAULT 0, "modelClass" TEXT DEFAULT NULL, "maxContext" INTEGER DEFAULT NULL,
    "maxTokens" INTEGER DEFAULT NULL, "supportsImageUpload" INTEGER DEFAULT 0,
    "transport" TEXT NOT NULL DEFAULT 'api', "courierDeltaMode" INTEGER DEFAULT 1,
    "pseudoToolMode" TEXT DEFAULT 'auto', "multiCharacterPrefill" INTEGER DEFAULT 1,
    "fallbackProfileId" TEXT, "allowTierFallback" INTEGER DEFAULT 0, "maxImagesPerRequest" INTEGER DEFAULT 4,
    "toolResultVerbatimTurns" INTEGER DEFAULT 3, "chatCallCount" INTEGER DEFAULT 0,
    "chatPromptTokens" INTEGER DEFAULT 0, "chatCompletionTokens" INTEGER DEFAULT 0,
    "chatCacheReadTokens" INTEGER DEFAULT 0, "chatCacheWriteTokens" INTEGER DEFAULT 0,
    "automaticCallCount" INTEGER DEFAULT 0, "automaticPromptTokens" INTEGER DEFAULT 0,
    "automaticCompletionTokens" INTEGER DEFAULT 0, "automaticCacheReadTokens" INTEGER DEFAULT 0,
    "automaticCacheWriteTokens" INTEGER DEFAULT 0);
    CREATE INDEX "idx_connection_profiles_createdAt" ON "connection_profiles" ("createdAt" DESC);
    CREATE INDEX "idx_connection_profiles_provider" ON "connection_profiles" ("provider");
    CREATE INDEX "idx_connection_profiles_userId" ON "connection_profiles" ("userId");`,
  image_profiles: `CREATE TABLE "image_profiles" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL,
    "apiKeyId" TEXT, "baseUrl" TEXT, "modelName" TEXT NOT NULL, "parameters" TEXT DEFAULT '{}',
    "isDefault" INTEGER DEFAULT 0, "tags" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL, "isDangerousCompatible" INTEGER DEFAULT 0);
    CREATE INDEX "idx_image_profiles_createdAt" ON "image_profiles" ("createdAt" DESC);
    CREATE INDEX "idx_image_profiles_userId" ON "image_profiles" ("userId");`,
  embedding_profiles: `CREATE TABLE "embedding_profiles" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL,
    "apiKeyId" TEXT, "baseUrl" TEXT, "modelName" TEXT NOT NULL, "dimensions" INTEGER,
    "truncateToDimensions" INTEGER DEFAULT NULL, "normalizeL2" INTEGER DEFAULT 1,
    "isDefault" INTEGER DEFAULT 0, "tags" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL);
    CREATE INDEX "idx_embedding_profiles_createdAt" ON "embedding_profiles" ("createdAt" DESC);
    CREATE INDEX "idx_embedding_profiles_userId" ON "embedding_profiles" ("userId");`,
};

function createTables() {
  for (const table of PROFILE_TABLES) db.exec(TABLE_DDL[table]);
  // Added later by add-connection-profile-unique-name-index-v1.
  db.exec(`CREATE UNIQUE INDEX "idx_connection_profiles_userId_name" ON "connection_profiles" ("userId", lower(trim("name")))`);
}

const USERS = ['user-a', 'user-b', 'user-c'];

/**
 * Per table: user-a has three defaults inserted Zeta, Alpha, Mid (rowid order
 * differs from name order), user-b two, user-c one default and one other.
 */
function seed() {
  for (const table of PROFILE_TABLES) {
    const insert = db.prepare(
      `INSERT INTO "${table}" ("id","userId","name","provider","modelName","isDefault","createdAt","updatedAt")
       VALUES (?,?,?,'OPENAI','m',?,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    );
    const rows: Array<[string, string, string, number]> = [
      ['a-zeta', 'user-a', 'Zeta', 1],
      ['b-other', 'user-b', 'Other', 0],
      ['a-alpha', 'user-a', 'Alpha', 1],
      ['b-yarrow', 'user-b', 'Yarrow', 1],
      ['c-only', 'user-c', 'Only', 1],
      ['a-mid', 'user-a', '  mid  ', 1],
      ['b-bramble', 'user-b', 'Bramble', 1],
      ['c-spare', 'user-c', 'Spare', 0],
      ['a-plain', 'user-a', 'Plain', 0],
    ];
    for (const [id, userId, name, isDefault] of rows) insert.run(`${table}:${id}`, userId, name, isDefault);
  }
}

/** What the repository's findDefault returns: the same query the server builds. */
function serverDefault(table: string, userId: string): string | undefined {
  const query = buildSelectQuery(table, { userId, isDefault: true }, { limit: 1 });
  return (db.prepare(query.sql).get(...query.params) as { id: string } | undefined)?.id;
}

const defaultsOf = (table: string, userId: string) =>
  (db.prepare(`SELECT id FROM "${table}" WHERE "userId" = ? AND "isDefault" = 1`).all(userId) as Array<{ id: string }>)
    .map((r) => r.id);

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  createTables();
  seed();
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('repair-duplicate-default-profiles-v1', () => {
  it('is registered and labelled for the loading screen', async () => {
    expect(migrations).toContain(migration);
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
    expect(await migration.shouldRun()).toBe(true);
  });

  it.each([
    ['without planner statistics', false],
    ['with planner statistics', true],
  ])('keeps the default findDefault returned, per table and user (%s)', async (_label, analyze) => {
    if (analyze) db.exec('ANALYZE');
    const before = new Map<string, string | undefined>();
    for (const table of PROFILE_TABLES) {
      for (const userId of USERS) before.set(`${table}/${userId}`, serverDefault(table, userId));
    }

    const result = await migration.run();
    expect(result).toMatchObject({ success: true, itemsAffected: 3 * 3 }); // a: 2 cleared, b: 1, per table

    for (const table of PROFILE_TABLES) {
      for (const userId of USERS) {
        const kept = before.get(`${table}/${userId}`);
        expect(kept).toBeDefined();
        expect(defaultsOf(table, userId)).toEqual([kept]);
        expect(serverDefault(table, userId)).toBe(kept);
      }
    }
  });

  it('follows the planner, not the rowid: without statistics the connection default is the name that sorts first', async () => {
    await migration.run();
    expect(defaultsOf('connection_profiles', 'user-a')).toEqual(['connection_profiles:a-alpha']);
    expect(defaultsOf('connection_profiles', 'user-b')).toEqual(['connection_profiles:b-bramble']);
    // Image and embedding profiles have only the userId index: lowest rowid.
    expect(defaultsOf('image_profiles', 'user-a')).toEqual(['image_profiles:a-zeta']);
    expect(defaultsOf('embedding_profiles', 'user-b')).toEqual(['embedding_profiles:b-yarrow']);
  });

  it('leaves non-default rows and single defaults alone, and is idempotent', async () => {
    await migration.run();
    const again = await migration.run();
    expect(again).toMatchObject({ success: true, itemsAffected: 0 });
    for (const table of PROFILE_TABLES) {
      expect(defaultsOf(table, 'user-c')).toEqual([`${table}:c-only`]);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n).toBe(9);
    }
  });

  it('does not write planner statistics', async () => {
    await migration.run();
    expect(db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'`).get()).toBeUndefined();
  });

  it('skips a database without the profile tables', async () => {
    db.close();
    db = new Database(':memory:');
    (global as Record<string, unknown>).__testMainDb = db;
    expect(await migration.shouldRun()).toBe(false);
  });
});
