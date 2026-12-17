/**
 * drop-outfit-presets-table-v1 (#752): the cleartext JSON snapshot is written
 * only when there are rows to keep.
 *
 * Guards: migrations/scripts/drop-outfit-presets-table-v1.ts
 */

import fs from 'fs';
import os from 'os';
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

jest.mock('../../../lib/paths', () => ({
  getBaseDataDir: jest.fn(() => (global as Record<string, unknown>).__testBaseDir as string),
}));

import { dropOutfitPresetsTableMigration as migration } from '../../../migrations/scripts/drop-outfit-presets-table-v1';

let baseDir: string;

function tableExists(): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outfit_presets'`).get();
}

describe('drop-outfit-presets-table-v1', () => {
  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-outfit-presets-'));
    (global as Record<string, unknown>).__testBaseDir = baseDir;
    db.exec(`CREATE TABLE "outfit_presets" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT, "name" TEXT NOT NULL, "description" TEXT,
      "slots" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
    )`);
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it('drops an empty table without leaving a snapshot file', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toBe('Dropped the empty outfit_presets table');
    expect(tableExists()).toBe(false);
    expect(fs.existsSync(path.join(baseDir, 'backup'))).toBe(false);
  });

  it('snapshots the rows before dropping a table that has some', async () => {
    db.prepare('INSERT INTO outfit_presets (id, characterId, name, slots, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
      .run('p1', 'c1', 'Travelling', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(tableExists()).toBe(false);
    const payload = JSON.parse(fs.readFileSync(path.join(baseDir, 'backup', 'pre-drop-outfit-presets.json'), 'utf8'));
    expect(payload.rowCount).toBe(1);
    expect(payload.rows[0]).toMatchObject({ id: 'p1', name: 'Travelling' });
  });
});
