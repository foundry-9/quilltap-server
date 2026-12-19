/**
 * add-episode-extraction-watermark-v1 (#738): the column and its backfill
 * from the summary anchors land together or not at all.
 *
 * Guards: migrations/scripts/add-episode-extraction-watermark-v1.ts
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

import { addEpisodeExtractionWatermarkMigration as migration } from '../../../migrations/scripts/add-episode-extraction-watermark-v1';

const COLUMN = 'episodeExtractionWatermarkMessageId';

describe('add-episode-extraction-watermark-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "summaryAnchorMessageIds" TEXT)');
    db.prepare('INSERT INTO chats (id, summaryAnchorMessageIds) VALUES (?, ?)').run('folded', JSON.stringify(['m1', 'm7']));
    db.prepare('INSERT INTO chats (id, summaryAnchorMessageIds) VALUES (?, ?)').run('unfolded', '[]');
  });

  it('adds the column and stamps each folded chat with its last summary anchor', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(db.prepare(`SELECT ${COLUMN} AS w FROM chats WHERE id = 'folded'`).get().w).toBe('m7');
    expect(db.prepare(`SELECT ${COLUMN} AS w FROM chats WHERE id = 'unfolded'`).get().w).toBeNull();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('adds nothing when the backfill fails, so the next start does both', async () => {
    refuseUpdates('chats');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('chats')).not.toContain(COLUMN);
    await expect(migration.shouldRun()).resolves.toBe(true);

    db.exec('DROP TRIGGER "refuse_update_chats"');
    const retry = await migration.run();
    expect(retry.success).toBe(true);
    expect(db.prepare(`SELECT ${COLUMN} AS w FROM chats WHERE id = 'folded'`).get().w).toBe('m7');
  });
});
