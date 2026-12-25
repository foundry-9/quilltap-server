/**
 * add-profile-capability-fields-v1 — adds `connection_profiles.capability` and
 * `modelClassSource`, and settles the class of every classed profile from the
 * limits stored beside it (#776). Real SQLite, so the statements are exercised.
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const columnExists = (table: string, column: string) =>
    db()
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .some((c: { name: string }) => c.name === column);
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn(columnExists),
    addColumnIfMissing: jest.fn((table: string, column: string, def: string) => {
      if (columnExists(table, column)) return false;
      db().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${def}`);
      return true;
    }),
  };
});

import { addProfileCapabilityFieldsMigration as migration } from '../../../migrations/scripts/add-profile-capability-fields-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const insert = (id: string, modelClass: string | null, maxContext: number | null, maxTokens: number | null, parameters = '{}') =>
  db
    .prepare(
      `INSERT INTO "connection_profiles" ("id","modelClass","maxContext","maxTokens","parameters") VALUES (?,?,?,?,?)`,
    )
    .run(id, modelClass, maxContext, maxTokens, parameters);

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(
    `CREATE TABLE "connection_profiles" ("id" TEXT PRIMARY KEY, "modelClass" TEXT, "maxContext" INTEGER, "maxTokens" INTEGER, "parameters" TEXT)`,
  );
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

const rows = () =>
  Object.fromEntries(
    db
      .prepare(`SELECT "id", "modelClass", "modelClassSource", "capability" FROM "connection_profiles"`)
      .all()
      .map((r: { id: string; modelClass: string | null; modelClassSource: string | null; capability: string | null }) => [
        r.id,
        [r.modelClass, r.modelClassSource, r.capability],
      ]),
  );

describe('add-profile-capability-fields-v1', () => {
  it('is registered and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('waits for the migrations that add the columns it reads', () => {
    const byId = new Map(migrations.map((m) => [m.id, m]));
    const waitsFor = new Set<string>();
    const visit = (id: string): void => {
      for (const dep of byId.get(id)?.dependsOn ?? []) {
        if (waitsFor.has(dep)) continue;
        waitsFor.add(dep);
        visit(dep);
      }
    };
    visit(migration.id);
    expect(waitsFor).toContain('add-connection-profile-model-class-field-v1'); // modelClass, maxContext
    expect(waitsFor).toContain('add-connection-profile-max-tokens-field-v1'); // maxTokens
  });

  it('adds both columns and settles each class from the limits beside it', async () => {
    insert('old-deep', 'Deep', 262_144, 32_768); // derived before Expansive existed
    insert('true-deep', 'Deep', 1_000_000, 64_000); // derived, and still Deep
    insert('by-hand', 'Compact', 262_144, 32_768); // the limits do not derive Compact
    insert('no-limits', 'Extended', null, null); // nothing to judge by
    insert('params-limit', 'Deep', 262_144, null, '{"max_tokens":16000}'); // output limit saved by the editor
    insert('junk-params', 'Deep', 262_144, null, 'not json');
    insert('no-class', null, 200_000, 8192);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(rows()).toEqual({
      'old-deep': ['Expansive', 'derived', null],
      'true-deep': ['Deep', 'derived', null],
      'by-hand': ['Compact', 'chosen', null],
      'no-limits': ['Extended', null, null],
      'params-limit': ['Expansive', 'derived', null],
      'junk-params': ['Deep', null, null],
      'no-class': [null, null, null],
    });
    expect(result.itemsAffected).toBe(4);
  });

  it('has nothing to do once it has run, and a rerun changes nothing', async () => {
    insert('old-deep', 'Deep', 262_144, 32_768);
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);

    db.prepare(`UPDATE "connection_profiles" SET "modelClass" = 'Deep', "modelClassSource" = 'chosen', "capability" = 'flagship'`).run();
    const rerun = await migration.run();
    expect(rerun.success).toBe(true);
    expect(rows()).toEqual({ 'old-deep': ['Deep', 'chosen', 'flagship'] });
  });

  it('answers false without the table', async () => {
    db.exec(`DROP TABLE "connection_profiles"`);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
