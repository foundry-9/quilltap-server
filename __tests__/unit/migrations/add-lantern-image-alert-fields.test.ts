/**
 * add-lantern-image-alert-fields-v1 (#746): it adds one column to `projects`
 * and one to `chats`. The `projects` column is dropped by
 * cutover-projects-to-store-v1 and must not be put back; the `chats` column
 * is still added.
 *
 * Guards: migrations/scripts/add-lantern-image-alert-fields.ts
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

import { addLanternImageAlertFieldsMigration as migration } from '../../../migrations/scripts/add-lantern-image-alert-fields';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

function recordProjectsCutover(): void {
  db.exec('CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run('cutover-projects-to-store-v1');
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec('CREATE TABLE "projects" ("id" TEXT PRIMARY KEY); CREATE TABLE "chats" ("id" TEXT PRIMARY KEY);');
});

afterEach(() => {
  db.close();
});

describe('add-lantern-image-alert-fields-v1', () => {
  it('adds both columns before the projects cutover', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('projects')).toContain('defaultAlertCharactersOfLanternImages');
    expect(columns('chats')).toContain('alertCharactersOfLanternImages');
  });

  it('adds only the chats column once the projects cutover is recorded', async () => {
    recordProjectsCutover();

    await expect(migration.shouldRun()).resolves.toBe(true);
    await migration.run();

    expect(columns('projects')).not.toContain('defaultAlertCharactersOfLanternImages');
    expect(columns('chats')).toContain('alertCharactersOfLanternImages');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('has nothing to do after the cutover when the chats column is already there', async () => {
    recordProjectsCutover();
    db.exec('ALTER TABLE "chats" ADD COLUMN "alertCharactersOfLanternImages" INTEGER DEFAULT NULL');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
