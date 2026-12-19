/**
 * add-chat-type-field-v1 (#738): the gate looks at both columns and the index,
 * so a run cut off after the first column is finished at the next start.
 *
 * Guards: migrations/scripts/add-chat-type-field.ts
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

import { addChatTypeFieldMigration as migration } from '../../../migrations/scripts/add-chat-type-field';

function hasIndex(): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_chats_chatType'`).get();
}

describe('add-chat-type-field-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO chats (id) VALUES (?)').run('chat-1');
  });

  it('adds both columns and the index', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('chats')).toEqual(expect.arrayContaining(['chatType', 'helpPageUrl']));
    expect(hasIndex()).toBe(true);
    expect(db.prepare('SELECT chatType, helpPageUrl FROM chats').get()).toEqual({ chatType: 'salon', helpPageUrl: null });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('finishes a run that was cut off after the first column', async () => {
    db.exec(`ALTER TABLE "chats" ADD COLUMN "chatType" TEXT DEFAULT 'salon'`);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('chats')).toContain('helpPageUrl');
    expect(hasIndex()).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('finishes a run that was cut off before the index', async () => {
    db.exec(`ALTER TABLE "chats" ADD COLUMN "chatType" TEXT DEFAULT 'salon'`);
    db.exec(`ALTER TABLE "chats" ADD COLUMN "helpPageUrl" TEXT DEFAULT NULL`);

    await expect(migration.shouldRun()).resolves.toBe(true);
    expect((await migration.run()).success).toBe(true);
    expect(hasIndex()).toBe(true);
  });
});
