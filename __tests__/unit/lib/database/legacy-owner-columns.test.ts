/**
 * @jest-environment node
 *
 * The legacy owner column is filled at insert (refactor-4-17-data-model-leftovers
 * §5.7, U3). No schema declares `userId` any more, so the insert builders —
 * `SQLiteCollection.insertOne` / `insertMany` — set it to the single user's id
 * on a table registered in `LEGACY_OWNER_COLUMN_TABLES` that physically has
 * the column, checked once per table. A template table is not registered and
 * keeps whatever the row says (NULL for a new user template). Against a real
 * in-memory SQLite database, with the column `NOT NULL` as on a real instance.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  LEGACY_OWNER_COLUMN_TABLES,
  needsLegacyOwner,
  withLegacyOwner,
  withoutLegacyOwner,
} from '@/lib/database/legacy-owner-columns';
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const RETIRED_USER_ID = '2e3f4a5b-0000-4000-8000-00000000c0de';

let db: DatabaseType;

beforeEach(() => {
  db = new Database(':memory:');
});

afterEach(() => {
  db.close();
});

function ownerOf(table: string, id: string): string | null | undefined {
  const row = db.prepare(`SELECT "userId" FROM "${table}" WHERE "id" = ?`).get(id) as { userId: string | null } | undefined;
  return row?.userId;
}

describe('LEGACY_OWNER_COLUMN_TABLES', () => {
  it('names the thirteen NOT NULL owner tables and not the template tables', () => {
    expect([...LEGACY_OWNER_COLUMN_TABLES].sort()).toEqual([
      'api_keys', 'background_jobs', 'characters', 'chats', 'connection_profiles',
      'embedding_profiles', 'embedding_status', 'files', 'image_profiles', 'llm_logs',
      'plugin_configs', 'tags', 'tfidf_vocabularies',
    ]);
    expect(LEGACY_OWNER_COLUMN_TABLES.has('prompt_templates')).toBe(false);
    expect(LEGACY_OWNER_COLUMN_TABLES.has('roleplay_templates')).toBe(false);
    // Dropped tables leave the list: folders (4.17), chat_settings (4.18).
    expect(LEGACY_OWNER_COLUMN_TABLES.has('folders')).toBe(false);
    expect(LEGACY_OWNER_COLUMN_TABLES.has('chat_settings')).toBe(false);
  });
});

describe('needsLegacyOwner', () => {
  it('is true for a registered table that has the column', () => {
    db.exec('CREATE TABLE "tags" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT)');
    expect(needsLegacyOwner(db, 'tags')).toBe(true);
  });

  it('is false for a registered table without the column (one created after 4.17 from its schema)', () => {
    db.exec('CREATE TABLE "llm_logs" ("id" TEXT PRIMARY KEY, "type" TEXT)');
    expect(needsLegacyOwner(db, 'llm_logs')).toBe(false);
  });

  it('is false for a table that is not registered, even with the column', () => {
    db.exec('CREATE TABLE "roleplay_templates" ("id" TEXT PRIMARY KEY, "userId" TEXT, "name" TEXT)');
    expect(needsLegacyOwner(db, 'roleplay_templates')).toBe(false);
  });

  it('reads a table again when it did not exist at the first check', () => {
    expect(needsLegacyOwner(db, 'chats')).toBe(false);
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)');
    expect(needsLegacyOwner(db, 'chats')).toBe(true);
  });

  it('reads the columns once per table and connection', () => {
    db.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)');
    const prepare = jest.spyOn(db, 'prepare');
    needsLegacyOwner(db, 'files');
    needsLegacyOwner(db, 'files');
    needsLegacyOwner(db, 'files');
    const pragmaReads = prepare.mock.calls.filter(([sql]) => String(sql).includes('pragma_table_info'));
    expect(pragmaReads).toHaveLength(1);
    prepare.mockRestore();
  });
});

describe('withLegacyOwner / withoutLegacyOwner', () => {
  it('sets the single user, replacing any owner the row carries', () => {
    expect(withLegacyOwner({ id: 'a' }, 'tags', true)).toEqual({ id: 'a', userId: SINGLE_USER_ID });
    expect(withLegacyOwner({ id: 'a', userId: RETIRED_USER_ID }, 'tags', true)).toEqual({ id: 'a', userId: SINGLE_USER_ID });
  });

  it('leaves the row alone when no stamp is wanted', () => {
    const row = { id: 'a', userId: null };
    expect(withLegacyOwner(row, 'roleplay_templates', false)).toBe(row);
  });

  it('takes an archived row\'s owner off, and leaves a row without one as it is', () => {
    expect(withoutLegacyOwner({ id: 'a', userId: RETIRED_USER_ID, name: 'x' })).toEqual({ id: 'a', name: 'x' });
    const bare = { id: 'b' };
    expect(withoutLegacyOwner(bare)).toBe(bare);
  });
});

describe('SQLiteCollection inserts fill the column', () => {
  it('insertOne stamps a registered table whose column is NOT NULL', async () => {
    db.exec('CREATE TABLE "tags" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL)');
    const tags = new SQLiteCollection<Record<string, unknown>>(db, 'tags');
    await tags.insertOne({ id: 't1', name: 'Velvet Rope' });
    await tags.insertOne({ id: 't2', name: 'Gaslight', userId: RETIRED_USER_ID });
    expect(ownerOf('tags', 't1')).toBe(SINGLE_USER_ID);
    expect(ownerOf('tags', 't2')).toBe(SINGLE_USER_ID);
  });

  it('insertMany stamps every row (the job queue\'s createBatch path)', async () => {
    db.exec('CREATE TABLE "background_jobs" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "type" TEXT NOT NULL)');
    const jobs = new SQLiteCollection<Record<string, unknown>>(db, 'background_jobs');
    await jobs.insertMany([
      { id: 'j1', type: 'MEMORY_EXTRACTION' },
      { id: 'j2', type: 'TITLE_UPDATE' },
    ]);
    expect(ownerOf('background_jobs', 'j1')).toBe(SINGLE_USER_ID);
    expect(ownerOf('background_jobs', 'j2')).toBe(SINGLE_USER_ID);
  });

  it('a registered table without the column takes the row as given', async () => {
    db.exec('CREATE TABLE "llm_logs" ("id" TEXT PRIMARY KEY, "type" TEXT NOT NULL)');
    const logs = new SQLiteCollection<Record<string, unknown>>(db, 'llm_logs');
    await logs.insertOne({ id: 'l1', type: 'TITLE_GENERATION' });
    expect(db.prepare('SELECT "id" FROM "llm_logs"').all()).toEqual([{ id: 'l1' }]);
  });

  it('a template table is not stamped: a new user template keeps a NULL owner', async () => {
    db.exec('CREATE TABLE "prompt_templates" ("id" TEXT PRIMARY KEY, "userId" TEXT, "name" TEXT NOT NULL)');
    const templates = new SQLiteCollection<Record<string, unknown>>(db, 'prompt_templates');
    await templates.insertOne({ id: 'p1', name: 'Logbook Voice' });
    expect(ownerOf('prompt_templates', 'p1')).toBeNull();
  });

  it('without the stamp a NOT NULL owner column refuses the row (what the stamp prevents)', () => {
    db.exec('CREATE TABLE "tags" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "name" TEXT NOT NULL)');
    expect(() => db.prepare('INSERT INTO "tags" ("id", "name") VALUES (?, ?)').run('t3', 'Bare')).toThrow(/NOT NULL/);
  });
});
