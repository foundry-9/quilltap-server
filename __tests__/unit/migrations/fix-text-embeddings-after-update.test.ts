/**
 * fix-text-embeddings-after-update-v1 (#747): embeddings stored as JSON text
 * are converted a page at a time, and a row that cannot be converted neither
 * stops the pass nor is read for ever.
 *
 * Guards: migrations/scripts/fix-text-embeddings-after-update.ts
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

import { fixTextEmbeddingsAfterUpdateMigration as migration } from '../../../migrations/scripts/fix-text-embeddings-after-update';

const ROWS = 1203;

function typesOf(table: string): Record<string, number> {
  return Object.fromEntries(
    (db.prepare(`SELECT typeof(embedding) AS t, COUNT(*) AS n FROM "${table}" GROUP BY 1`).all() as Array<{ t: string; n: number }>).map((r) => [r.t, r.n])
  );
}

describe('fix-text-embeddings-after-update-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "embedding")');
    db.exec('CREATE TABLE "vector_entries" ("id" TEXT PRIMARY KEY, "embedding")');
    const memory = db.prepare('INSERT INTO memories (id, embedding) VALUES (?, ?)');
    const entry = db.prepare('INSERT INTO vector_entries (id, embedding) VALUES (?, ?)');
    db.transaction(() => {
      for (let i = 0; i < ROWS; i++) {
        memory.run(`m${i}`, JSON.stringify([i, 0.5]));
        entry.run(`v${i}`, JSON.stringify([i, 0.25]));
      }
      memory.run('m-broken', '[not json');
      memory.run('m-empty', '[]');
      memory.run('m-blob', Buffer.from(new Float32Array([1, 2]).buffer));
      entry.run('v-broken', '[not json');
    })();
  });

  it('converts every text embedding across several pages and leaves what it cannot read', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    // The unreadable row stays text; the empty one is cleared; the rest are blobs.
    expect(typesOf('memories')).toEqual({ blob: ROWS + 1, null: 1, text: 1 });
    expect(typesOf('vector_entries')).toEqual({ blob: ROWS, text: 1 });
    const last = db.prepare(`SELECT embedding FROM memories WHERE id = ?`).get(`m${ROWS - 1}`) as { embedding: Buffer };
    expect(Array.from(new Float32Array(last.embedding.buffer, last.embedding.byteOffset, 2))).toEqual([ROWS - 1, 0.5]);
  });

  it('never selects a whole table at once', async () => {
    const prepare = jest.spyOn(db, 'prepare');

    await migration.run();

    const selects = prepare.mock.calls.map(([sql]) => String(sql)).filter((sql) => /SELECT[\s\S]*embedding[\s\S]*FROM/i.test(sql) && !/COUNT\(\*\)/i.test(sql));
    expect(selects.length).toBeGreaterThan(0);
    for (const sql of selects) expect(sql).toMatch(/LIMIT \?/);
  });
});
