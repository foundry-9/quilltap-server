/**
 * add-chat-image-profile-field-v1 (#738): the column and its backfill from
 * the participants land together or not at all.
 *
 * Guards: migrations/scripts/add-chat-image-profile-field.ts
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

import { addChatImageProfileFieldMigration as migration } from '../../../migrations/scripts/add-chat-image-profile-field';

function imageProfileOf(id: string): string | null {
  return (db.prepare('SELECT imageProfileId FROM chats WHERE id = ?').get(id) as { imageProfileId: string | null }).imageProfileId;
}

describe('add-chat-image-profile-field-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "participants" TEXT)');
    const add = db.prepare('INSERT INTO chats (id, participants) VALUES (?, ?)');
    add.run('with-profile', JSON.stringify([{ id: 'p1' }, { id: 'p2', imageProfileId: 'img-1' }]));
    add.run('without', JSON.stringify([{ id: 'p1' }]));
    add.run('broken', '{not json');
    add.run('with-null-entry', JSON.stringify([null, { id: 'p3', imageProfileId: 'img-2' }]));
  });

  it('adds the column and takes each chat\'s image profile from its participants', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(imageProfileOf('with-profile')).toBe('img-1');
    expect(imageProfileOf('without')).toBeNull();
    expect(imageProfileOf('broken')).toBeNull();
    expect(imageProfileOf('with-null-entry')).toBe('img-2');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('adds nothing when the backfill fails, so the next start does both', async () => {
    refuseUpdates('chats');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('chats')).not.toContain('imageProfileId');
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
