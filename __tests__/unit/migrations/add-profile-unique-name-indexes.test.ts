/**
 * @jest-environment node
 *
 * add-profile-unique-name-indexes-v1 — image and embedding profile names
 * become unique within their kind, ignoring capitals and surrounding spaces
 * (refactor 4.17 profile kernel, §5.3). Real SQLite, with the three profile
 * tables created from DDL.md's full column lists and their indexes in the
 * order a real database got them:
 *
 *   - the oldest holder of a name keeps it exactly as stored; each later
 *     duplicate (by case, by spaces, by non-ASCII case) gets " (2)", " (3)" …,
 *     skipping a name another row already holds;
 *   - each user's names are their own;
 *   - the unique index is created on each table and refuses a later duplicate;
 *   - no rows, an index already present, and a second run change nothing;
 *   - `connection_profiles` is not touched.
 *
 * Guards: migrations/scripts/add-profile-unique-name-indexes-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn((table: string, column: string) =>
      db()
        .prepare(`PRAGMA table_info("${table}")`)
        .all()
        .some((c: { name: string }) => c.name === column),
    ),
  };
});

import {
  NAMED_PROFILE_TABLES,
  addProfileUniqueNameIndexesMigration as migration,
} from '../../../migrations/scripts/add-profile-unique-name-indexes-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as { reportProgress: jest.Mock };

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

/** The three profile tables and their indexes as DDL.md has them, in the order a real database got them. */
const SCHEMA = `
  CREATE TABLE "connection_profiles" (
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
  CREATE INDEX "idx_connection_profiles_userId" ON "connection_profiles" ("userId");
  CREATE UNIQUE INDEX "idx_connection_profiles_userId_name" ON "connection_profiles" ("userId", lower(trim("name")));
  CREATE TABLE "embedding_profiles" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL,
    "apiKeyId" TEXT, "baseUrl" TEXT, "modelName" TEXT NOT NULL, "dimensions" INTEGER,
    "truncateToDimensions" INTEGER DEFAULT NULL, "normalizeL2" INTEGER DEFAULT 1,
    "isDefault" INTEGER DEFAULT 0, "tags" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL);
  CREATE INDEX "idx_embedding_profiles_createdAt" ON "embedding_profiles" ("createdAt" DESC);
  CREATE INDEX "idx_embedding_profiles_userId" ON "embedding_profiles" ("userId");
  CREATE TABLE "image_profiles" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL,
    "apiKeyId" TEXT, "baseUrl" TEXT, "modelName" TEXT NOT NULL, "parameters" TEXT DEFAULT '{}',
    "isDefault" INTEGER DEFAULT 0, "tags" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL, "isDangerousCompatible" INTEGER DEFAULT 0);
  CREATE INDEX "idx_image_profiles_createdAt" ON "image_profiles" ("createdAt" DESC);
  CREATE INDEX "idx_image_profiles_userId" ON "image_profiles" ("userId");
`;

const ME = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const OTHER = 'user-b';
const STAMP = '2026-01-01T00:00:00.000Z';
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute)).toISOString();

function insert(table: string, id: string, name: string, minute: number, userId = ME) {
  db.prepare(
    `INSERT INTO "${table}" ("id","userId","name","provider","modelName","createdAt","updatedAt")
     VALUES (?,?,?,'OPENAI','m',?,?)`,
  ).run(id, userId, name, at(minute), STAMP);
}

const nameOf = (table: string, id: string) => (db.prepare(`SELECT name FROM "${table}" WHERE id = ?`).get(id) as { name: string }).name;
const updatedAtOf = (table: string, id: string) =>
  (db.prepare(`SELECT updatedAt FROM "${table}" WHERE id = ?`).get(id) as { updatedAt: string }).updatedAt;
const hasIndex = (name: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(name);

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(SCHEMA);
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('add-profile-unique-name-indexes-v1', () => {
  it('is registered after the re-home and the one-default repair, and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(migration.dependsOn).toEqual(
      expect.arrayContaining(['sqlite-initial-schema-v1', 'repair-duplicate-default-profiles-v1', 'rehome-retired-user-rows-v1']),
    );
  });

  it.each(NAMED_PROFILE_TABLES.map((t) => [t.table, t.index] as const))(
    'renames later duplicates in %s, oldest first, and creates %s',
    async (table, index) => {
      // Inserted out of age order on purpose: age, not rowid, decides.
      insert(table, 'flux-lower', 'flux', 2);
      insert(table, 'flux-original', 'Flux', 1);
      insert(table, 'flux-spaced', '  FLUX ', 3);
      insert(table, 'flux-two', 'flux (2)', 4);
      insert(table, 'eclair-upper', 'ÉCLAIR', 5);
      insert(table, 'eclair-lower', 'éclair', 6);
      insert(table, 'lone-spaced', '  Lone  ', 7);
      insert(table, 'other-flux', 'Flux', 8, OTHER);

      expect(await migration.shouldRun()).toBe(true);
      const result = await migration.run();
      expect(result).toMatchObject({ success: true, itemsAffected: 3 });

      expect(nameOf(table, 'flux-original')).toBe('Flux');
      // "flux (2)" is already held by an untouched row, so the first duplicate skips it.
      expect(nameOf(table, 'flux-lower')).toBe('flux (3)');
      expect(nameOf(table, 'flux-spaced')).toBe('FLUX (4)');
      expect(nameOf(table, 'flux-two')).toBe('flux (2)');
      // SQLite's lower() would let these two stand; the application would not.
      expect(nameOf(table, 'eclair-upper')).toBe('ÉCLAIR');
      expect(nameOf(table, 'eclair-lower')).toBe('éclair (2)');
      // A name nothing else holds stays exactly as stored, spaces and all.
      expect(nameOf(table, 'lone-spaced')).toBe('  Lone  ');
      // Another user's rows are their own.
      expect(nameOf(table, 'other-flux')).toBe('Flux');

      // A renamed row is dated; an untouched one is not.
      expect(updatedAtOf(table, 'flux-lower')).not.toBe(STAMP);
      expect(updatedAtOf(table, 'flux-original')).toBe(STAMP);

      expect(hasIndex(index)).toBe(true);
      expect(() => insert(table, 'late', ' fLUx ', 9)).toThrow(/UNIQUE constraint failed/);
      expect(() => insert(table, 'late-other-user', 'flux', 9, 'user-c')).not.toThrow();
    },
  );

  it('renames three of a name to (2) and (3), and reports progress per table', async () => {
    insert('image_profiles', 'a', 'Studio', 1);
    insert('image_profiles', 'b', 'studio', 2);
    insert('image_profiles', 'c', 'STUDIO', 3);
    await migration.run();
    expect(['a', 'b', 'c'].map((id) => nameOf('image_profiles', id))).toEqual(['Studio', 'studio (2)', 'STUDIO (3)']);
    expect(reportProgress).toHaveBeenCalledWith(1, 2, 'profile kinds');
    expect(reportProgress).toHaveBeenCalledWith(2, 2, 'profile kinds');
  });

  it('gives a second blank name a numbered one', async () => {
    insert('embedding_profiles', 'blank-1', '', 1);
    insert('embedding_profiles', 'blank-2', '   ', 2);
    await migration.run();
    expect(nameOf('embedding_profiles', 'blank-1')).toBe('');
    expect(nameOf('embedding_profiles', 'blank-2')).toBe(' (2)');
  });

  it('creates both indexes on tables with no rows', async () => {
    expect(await migration.shouldRun()).toBe(true);
    expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 0 });
    for (const { index } of NAMED_PROFILE_TABLES) expect(hasIndex(index)).toBe(true);
    expect(await migration.shouldRun()).toBe(false);
  });

  it('meets an index that already exists, and a second run changes nothing', async () => {
    db.exec(`CREATE UNIQUE INDEX "idx_image_profiles_userId_name" ON "image_profiles" ("userId", lower(trim("name")))`);
    insert('embedding_profiles', 'x', 'Index', 1);
    insert('embedding_profiles', 'y', 'index', 2);
    expect(await migration.shouldRun()).toBe(true);
    expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 1 });

    const before = db.prepare(`SELECT id, name, updatedAt FROM "embedding_profiles" ORDER BY id`).all();
    expect(await migration.shouldRun()).toBe(false);
    expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 0 });
    expect(db.prepare(`SELECT id, name, updatedAt FROM "embedding_profiles" ORDER BY id`).all()).toEqual(before);
  });

  it('does not touch connection profiles', async () => {
    db.prepare(
      `INSERT INTO "connection_profiles" ("id","userId","name","provider","modelName","createdAt","updatedAt")
       VALUES ('c1', ?, 'Flux', 'OPENAI', 'm', ?, ?)`,
    ).run(ME, at(1), STAMP);
    const before = db.prepare(`SELECT * FROM "connection_profiles"`).all();
    await migration.run();
    expect(db.prepare(`SELECT * FROM "connection_profiles"`).all()).toEqual(before);
  });

  it('rolls both tables back when an index cannot be created', async () => {
    insert('image_profiles', 'p', 'Flux', 1);
    insert('image_profiles', 'q', 'flux', 2);
    insert('embedding_profiles', 'e1', 'Index', 1);
    insert('embedding_profiles', 'e2', 'INDEX', 2);
    // A trigger that refuses the second table's rename stands in for a
    // failure part-way, after the first table is done.
    db.exec(`CREATE TRIGGER refuse_rename BEFORE UPDATE ON "embedding_profiles" BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    const result = await migration.run();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/refused/);
    expect(nameOf('image_profiles', 'q')).toBe('flux');
    for (const { index } of NAMED_PROFILE_TABLES) expect(hasIndex(index)).toBe(false);
    expect(await migration.shouldRun()).toBe(true);
  });

  it('skips a database without the profile tables', async () => {
    db.close();
    db = new Database(':memory:');
    (global as Record<string, unknown>).__testMainDb = db;
    expect(await migration.shouldRun()).toBe(false);
  });
});
