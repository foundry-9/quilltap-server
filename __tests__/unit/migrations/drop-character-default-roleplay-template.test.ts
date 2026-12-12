/**
 * @jest-environment node
 *
 * drop-character-default-roleplay-template-v1 — drops the never-read
 * `characters.defaultRoleplayTemplateId` column against a real SQLite
 * database. Every other column and every row survive; a database without the
 * column has nothing to do.
 *
 * Guards: migrations/scripts/drop-character-default-roleplay-template-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const columns = (table: string) =>
    db().prepare(`SELECT name FROM pragma_table_info(?)`).all(table).map((c: { name: string }) => c.name);
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn((table: string, column: string) => columns(table).includes(column)),
  };
});

import { dropCharacterDefaultRoleplayTemplateMigration as migration } from '../../../migrations/scripts/drop-character-default-roleplay-template-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const columns = (): string[] =>
  db.prepare(`SELECT name FROM pragma_table_info('characters')`).all().map((c: { name: string }) => c.name);

function createTable(withColumn: boolean) {
  db.exec(`
    CREATE TABLE "characters" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "defaultConnectionProfileId" TEXT,
      "defaultPartnerId" TEXT,
      ${withColumn ? '"defaultRoleplayTemplateId" TEXT,' : ''}
      "defaultImageProfileId" TEXT,
      "isFavorite" INTEGER DEFAULT 0,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE INDEX "idx_characters_userId" ON "characters" ("userId");
  `);
}

function seed() {
  const insert = db.prepare(
    `INSERT INTO "characters" ("id","userId","name","defaultConnectionProfileId","defaultRoleplayTemplateId","isFavorite","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  insert.run('c1', 'u1', 'Pemberton Gearwright', 'profile-1', 'template-1', 1, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
  insert.run('c2', 'u1', 'Clementine Vane', null, null, 0, '2026-01-03T00:00:00.000Z', '2026-01-04T00:00:00.000Z');
}

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('drop-character-default-roleplay-template-v1', () => {
  it('is registered, introduced in 4.17.0, runs after the template rekey and is labelled', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('drop-character-default-roleplay-template-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(migration.dependsOn).toEqual(['rekey-built-in-roleplay-templates-v1']);
    expect(migrations.indexOf(migration)).toBeGreaterThan(
      migrations.findIndex((m) => m.id === 'rekey-built-in-roleplay-templates-v1'),
    );
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs when the column exists', async () => {
    createTable(true);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('drops the column and keeps every other column, row and index', async () => {
    createTable(true);
    seed();
    const before = columns();

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(columns()).toEqual(before.filter((c) => c !== 'defaultRoleplayTemplateId'));
    expect(db.prepare('SELECT * FROM "characters" ORDER BY "id"').all()).toEqual([
      {
        id: 'c1', userId: 'u1', name: 'Pemberton Gearwright', defaultConnectionProfileId: 'profile-1',
        defaultPartnerId: null, defaultImageProfileId: null, isFavorite: 1,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      },
      {
        id: 'c2', userId: 'u1', name: 'Clementine Vane', defaultConnectionProfileId: null,
        defaultPartnerId: null, defaultImageProfileId: null, isFavorite: 0,
        createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z',
      },
    ]);
    expect(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_characters_userId'`).get()).toBeTruthy();
  });

  it('has nothing to do once it has run', async () => {
    createTable(true);
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run on a database without the column', async () => {
    createTable(false);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without a characters table', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
