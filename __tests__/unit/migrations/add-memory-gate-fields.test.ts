/**
 * add-memory-gate-fields-v1 (#738): the four columns and the importance sync
 * land together or not at all.
 *
 * Guards: migrations/scripts/add-memory-gate-fields.ts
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

import { addMemoryGateFieldsMigration as migration } from '../../../migrations/scripts/add-memory-gate-fields';

const GATE_COLUMNS = ['reinforcementCount', 'lastReinforcedAt', 'relatedMemoryIds', 'reinforcedImportance'];

describe('add-memory-gate-fields-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "importance" REAL)');
    db.prepare('INSERT INTO memories (id, importance) VALUES (?, ?)').run('weighty', 0.9);
    db.prepare('INSERT INTO memories (id, importance) VALUES (?, ?)').run('middling', 0.5);
  });

  it('adds the columns and starts reinforcedImportance at each memory\'s importance', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('memories')).toEqual(expect.arrayContaining(GATE_COLUMNS));
    const rows = db.prepare('SELECT id, reinforcedImportance, reinforcementCount, relatedMemoryIds FROM memories ORDER BY id').all();
    expect(rows).toEqual([
      { id: 'middling', reinforcedImportance: 0.5, reinforcementCount: 1, relatedMemoryIds: '[]' },
      { id: 'weighty', reinforcedImportance: 0.9, reinforcementCount: 1, relatedMemoryIds: '[]' },
    ]);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('adds nothing when the sync fails, so the next start does both', async () => {
    refuseUpdates('memories');

    const result = await migration.run();

    expect(result.success).toBe(false);
    for (const column of GATE_COLUMNS) {
      expect(columns('memories')).not.toContain(column);
    }
    await expect(migration.shouldRun()).resolves.toBe(true);

    db.exec('DROP TRIGGER "refuse_update_memories"');
    const retry = await migration.run();
    expect(retry.success).toBe(true);
    expect(
      (db.prepare(`SELECT reinforcedImportance FROM memories WHERE id = 'weighty'`).get() as { reinforcedImportance: number }).reinforcedImportance
    ).toBe(0.9);
  });
});
