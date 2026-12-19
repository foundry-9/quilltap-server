/**
 * convert-scenario-to-scenarios-v1 (#738), against a real database: the new
 * column and the copy of the old `scenario` text land together, a run an
 * earlier build left half-done is finished, and the column is not put back
 * once the vault cutover has dropped it.
 *
 * Guards: migrations/scripts/convert-scenario-to-scenarios.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

import { convertScenarioToScenariosMigration as migration } from '../../../migrations/scripts/convert-scenario-to-scenarios';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function columns(): string[] {
  return (db.prepare('PRAGMA table_info("characters")').all() as Array<{ name: string }>).map((c) => c.name);
}

function scenariosOf(id: string): Array<{ title: string; content: string }> {
  return JSON.parse((db.prepare('SELECT scenarios FROM characters WHERE id = ?').get(id) as { scenarios: string }).scenarios);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "scenario" TEXT, "updatedAt" TEXT)');
  db.prepare('INSERT INTO characters (id, scenario, updatedAt) VALUES (?, ?, ?)').run('c1', 'A storm at the harbour.', '2026-01-01T00:00:00.000Z');
  db.prepare('INSERT INTO characters (id, scenario, updatedAt) VALUES (?, ?, ?)').run('c2', '', '2026-01-01T00:00:00.000Z');
});

afterEach(() => {
  db.close();
});

describe('convert-scenario-to-scenarios-v1', () => {
  it('adds the column and copies the old text into it', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(scenariosOf('c1')).toMatchObject([{ title: 'Default', content: 'A storm at the harbour.' }]);
    expect(scenariosOf('c2')).toEqual([]);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('adds nothing when the copy fails: the column and the copy land together', async () => {
    db.exec(`
      CREATE TRIGGER "refuse_update" BEFORE UPDATE ON "characters"
      BEGIN SELECT RAISE(ABORT, 'update refused'); END;
    `);

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns()).not.toContain('scenarios');
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('finishes a run an earlier build left after adding the column', async () => {
    db.exec(`ALTER TABLE "characters" ADD COLUMN "scenarios" TEXT DEFAULT '[]'`);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(scenariosOf('c1')).toMatchObject([{ content: 'A storm at the harbour.' }]);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('leaves a scenarios list that already has entries alone', async () => {
    db.exec(`ALTER TABLE "characters" ADD COLUMN "scenarios" TEXT DEFAULT '[]'`);
    const existing = JSON.stringify([{ id: 'x', title: 'Mine', content: 'Edited since.' }]);
    db.prepare('UPDATE characters SET scenarios = ? WHERE id = ?').run(existing, 'c1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not put the column back once the vault cutover has dropped it (#746)', async () => {
    db.exec('ALTER TABLE "characters" DROP COLUMN "scenario"');
    db.exec('CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run('cutover-characters-to-vault-v1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
