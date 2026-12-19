/**
 * normalize-vector-storage-v1 (#747): the index JSON, the text embeddings and
 * the rebuild of missing entries are each read a page at a time.
 *
 * Guards: migrations/scripts/normalize-vector-storage.ts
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

import { normalizeVectorStorageMigration as migration } from '../../../migrations/scripts/normalize-vector-storage';

const MEMORIES = 1105;

function count(sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

describe('normalize-vector-storage-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "characterId" TEXT, "embedding", "createdAt" TEXT)');
    db.exec(`CREATE TABLE "vector_indices" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT, "version" INTEGER, "dimensions" INTEGER,
      "entries" TEXT, "createdAt" TEXT, "updatedAt" TEXT
    )`);
    const memory = db.prepare('INSERT INTO memories (id, characterId, embedding, createdAt) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      for (let i = 0; i < MEMORIES; i++) {
        memory.run(`m${i}`, i % 2 === 0 ? 'c1' : 'c2', JSON.stringify([i, 0.5, 0.25]), '2026-01-01T00:00:00.000Z');
      }
      memory.run('m-broken', 'c1', '[not json', '2026-01-01T00:00:00.000Z');
    })();
    const index = db.prepare('INSERT INTO vector_indices (id, characterId, version, dimensions, entries, createdAt, updatedAt) VALUES (?, ?, 1, 3, ?, ?, ?)');
    index.run('c1', 'c1', JSON.stringify([{ id: 'm0', embedding: [0, 0.5, 0.25] }, { id: 'm2', embedding: [2, 0.5, 0.25] }]), 'x', 'x');
    index.run('c2', 'c2', JSON.stringify([{ id: 'm1', embedding: [1, 0.5, 0.25] }]), 'x', 'x');
    index.run('c3', 'c3', '{not json', 'x', 'x');
  });

  it('moves the index entries, converts the text embeddings and rebuilds the missing entries', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(columns('vector_indices')).not.toContain('entries');
    expect(count(`SELECT COUNT(*) AS n FROM memories WHERE typeof(embedding) = 'blob'`)).toBe(MEMORIES);
    expect(count(`SELECT COUNT(*) AS n FROM memories WHERE typeof(embedding) = 'text'`)).toBe(1);
    // Every memory with a readable embedding has its entry, whichever step made it.
    expect(count('SELECT COUNT(*) AS n FROM vector_entries')).toBe(MEMORIES);
    expect(count(`SELECT COUNT(*) AS n FROM vector_entries WHERE "characterId" = 'c2'`)).toBe(Math.floor(MEMORIES / 2));
    expect(db.prepare(`SELECT dimensions FROM vector_indices WHERE id = 'c1'`).get()).toEqual({ dimensions: 3 });
  });

  it('never selects a whole table of embeddings at once', async () => {
    const prepare = jest.spyOn(db, 'prepare');

    await migration.run();

    const selects = prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => /SELECT[\s\S]*(embedding|entries)[\s\S]*FROM "?(memories|vector_indices)/i.test(sql) && !/COUNT\(\*\)/i.test(sql));
    expect(selects.length).toBeGreaterThan(0);
    for (const sql of selects) expect(sql).toMatch(/LIMIT \?/);
  });
});
