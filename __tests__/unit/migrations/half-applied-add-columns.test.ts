/**
 * Three add-column migrations that add several columns, one ALTER each:
 *   - add-chat-danger-classification-fields-v1 (chats, five columns)
 *   - add-character-avatars-fields-v1 (chats, two columns)
 *   - add-character-wardrobe-flags-v1 (characters, two columns)
 *
 * A run cut off between two ALTERs (a full disk, an I/O error, a kill) left
 * the first column and not the rest, and `shouldRun` asked about the first
 * column only, so the rest were never added. Now `shouldRun` answers yes
 * while any of its columns is missing, and `run` adds the missing ones in
 * one transaction.
 *
 * Real SQLite in memory; `database-utils` hands the migrations that handle.
 *
 * Guards:
 *   - migrations/scripts/add-chat-danger-classification-fields.ts
 *   - migrations/scripts/add-character-avatars-fields.ts
 *   - migrations/scripts/add-character-wardrobe-flags.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: () => true,
    getSQLiteDatabase: () => db(),
    sqliteTableExists: (table: string) =>
      !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table),
    getSQLiteTableColumns: (table: string) => db().prepare(`PRAGMA table_info("${table}")`).all(),
  };
});

// The jest moduleNameMapper replaces the bare name with a no-op mock; use the
// real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import type { Migration } from '../../../migrations/types';
import { addChatDangerClassificationFieldsMigration } from '../../../migrations/scripts/add-chat-danger-classification-fields';
import { addCharacterAvatarsFieldsMigration } from '../../../migrations/scripts/add-character-avatars-fields';
import { addCharacterWardrobeFlagsMigration } from '../../../migrations/scripts/add-character-wardrobe-flags';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const columnsOf = (table: string): string[] =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(c => c.name);

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
});

const cases: Array<{ migration: Migration; table: string; columns: string[] }> = [
  {
    migration: addChatDangerClassificationFieldsMigration,
    table: 'chats',
    columns: ['isDangerousChat', 'dangerScore', 'dangerCategories', 'dangerClassifiedAt', 'dangerClassifiedAtMessageCount'],
  },
  { migration: addCharacterAvatarsFieldsMigration, table: 'chats', columns: ['characterAvatars', 'avatarGenerationEnabled'] },
  { migration: addCharacterWardrobeFlagsMigration, table: 'characters', columns: ['canDressThemselves', 'canCreateOutfits'] },
];

describe.each(cases)('$migration.id', ({ migration, table, columns }) => {
  it('should run on a table a cut-off run left with only the first column, and the run finishes it', async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY, "${columns[0]}" TEXT)`);

    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(columns.length - 1);
    expect(columnsOf(table)).toEqual(['id', ...columns]);
    expect(await migration.shouldRun()).toBe(false);
  });

  it('adds every column to a table that has none, and nothing to one that has all', async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY)`);

    expect(await migration.shouldRun()).toBe(true);
    expect((await migration.run()).itemsAffected).toBe(columns.length);
    expect(columnsOf(table)).toEqual(['id', ...columns]);

    expect(await migration.shouldRun()).toBe(false);
    expect((await migration.run()).itemsAffected).toBe(0);
  });

  it('adds none of them when one ALTER fails', async () => {
    db.exec(`CREATE TABLE "${table}" ("id" TEXT PRIMARY KEY)`);
    const exec = db.exec.bind(db);
    const last = columns[columns.length - 1];
    db.exec = (sql: string) => {
      if (sql.includes(`"${last}"`)) throw new Error('SQLITE_FULL: database or disk is full');
      return exec(sql);
    };

    const result = await migration.run();
    db.exec = exec;

    expect(result.success).toBe(false);
    expect(columnsOf(table)).toEqual(['id']);
    expect(await migration.shouldRun()).toBe(true);
  });

  it('does not run when the table is absent', async () => {
    expect(await migration.shouldRun()).toBe(false);
  });
});
