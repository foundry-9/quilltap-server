/**
 * rename-persona-columns-v1 (#749): the JSON rewrite and the column rename
 * are one transaction, and a link an earlier, cut-off run already rewrote
 * keeps its id.
 *
 * Guards: migrations/scripts/rename-persona-columns.ts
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

import { renamePersonaColumnsMigration as migration } from '../../../migrations/scripts/rename-persona-columns';

function linksOf(id: string, column: string): unknown {
  return JSON.parse((db.prepare(`SELECT "${column}" AS links FROM characters WHERE id = ?`).get(id) as { links: string }).links);
}

describe('rename-persona-columns-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "personaLinks" TEXT)');
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "personaId" TEXT, "aboutCharacterId" TEXT)');
    db.prepare('INSERT INTO characters (id, personaLinks) VALUES (?, ?)').run('c1', JSON.stringify([{ personaId: 'p1', isDefault: true }]));
    db.prepare('INSERT INTO memories (id, personaId) VALUES (?, ?)').run('m1', 'p1');
  });

  it('rewrites the links, renames the column and drops memories.personaId', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(linksOf('c1', 'partnerLinks')).toEqual([{ partnerId: 'p1', isDefault: true }]);
    expect(columns('memories')).not.toContain('personaId');
    expect(db.prepare('SELECT aboutCharacterId FROM memories').get()).toEqual({ aboutCharacterId: 'p1' });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('keeps the id of a link an earlier, cut-off run already rewrote', async () => {
    // The old code committed the JSON rewrite row by row before the rename.
    db.prepare('UPDATE characters SET personaLinks = ? WHERE id = ?').run(JSON.stringify([{ partnerId: 'p1', isDefault: true }]), 'c1');

    expect((await migration.run()).success).toBe(true);

    expect(linksOf('c1', 'partnerLinks')).toEqual([{ partnerId: 'p1', isDefault: true }]);
  });

  it('changes nothing when a later step fails', async () => {
    refuseUpdates('memories');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('characters')).toContain('personaLinks');
    expect(linksOf('c1', 'personaLinks')).toEqual([{ personaId: 'p1', isDefault: true }]);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
