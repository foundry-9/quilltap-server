/**
 * @jest-environment node
 *
 * drop-legacy-folders-table-v1 — drops the legacy `folders` table (the
 * pre-Scriptorium file tree), against a real SQLite database built from the
 * initial schema's own `folders` DDL plus the unique index
 * `collapse-duplicate-folders-v1` adds. The table and every one of its
 * indexes go; the document-store folder table and other tables are left
 * alone; a database without the table has nothing to do.
 *
 * Guards: migrations/scripts/drop-legacy-folders-table-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({ reportProgress: jest.fn() }));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
  };
});

import { dropLegacyFoldersTableMigration as migration } from '../../../migrations/scripts/drop-legacy-folders-table-v1';
import { migrations } from '../../../migrations/scripts';
import { SQLITE_TABLES } from '../../../migrations/scripts/sqlite-initial-schema';
import { prettify, humanize } from '@/lib/startup/prettify';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as { reportProgress: jest.Mock };

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const U = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const tableExists = (name: string): boolean =>
  !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);

const indexesOn = (table: string): string[] =>
  db
    .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all(table)
    .map((r: { name: string }) => r.name);

/** The `folders` table as an instance has it: initial schema, its indexes, and the repository's createdAt index. */
function createLegacyFoldersTable() {
  const folders = SQLITE_TABLES.find((t) => t.name === 'folders')!;
  db.exec(folders.sql);
  for (const sql of folders.indexes) db.exec(sql);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_folders_createdAt" ON "folders" ("createdAt" DESC)`);
}

function insertFolder(id: string, folderPath: string, projectId: string | null) {
  db.prepare(
    `INSERT INTO "folders" ("id","userId","path","name","parentFolderId","projectId","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(id, U, folderPath, folderPath.replace(/\//g, ''), null, projectId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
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

describe('drop-legacy-folders-table-v1', () => {
  it('is registered after the owner re-home, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('drop-legacy-folders-table-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(migration.dependsOn).toEqual(
      expect.arrayContaining(['sqlite-initial-schema-v1', 'collapse-duplicate-folders-v1', 'rehome-retired-user-rows-v1']),
    );
    expect(migrations.findIndex((m) => m.id === 'rehome-retired-user-rows-v1')).toBeLessThan(migrations.indexOf(migration));
    expect(prettify(migration.id)).toBe('Clearing out the old card index nobody has consulted since the move…');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs while the table exists', async () => {
    createLegacyFoldersTable();
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('drops the table and all its indexes, and leaves other tables alone', async () => {
    createLegacyFoldersTable();
    insertFolder('11111111-1111-4111-8111-111111111111', '/story-backgrounds/', '22222222-2222-4222-8222-222222222222');
    insertFolder('33333333-3333-4333-8333-333333333333', '/maps/', null);
    db.exec(`CREATE TABLE "doc_mount_folders" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL)`);
    db.prepare(`INSERT INTO "doc_mount_folders" ("id","name") VALUES (?,?)`).run('f1', 'Wardrobe');
    expect(indexesOn('folders')).toEqual([
      'idx_folders_createdAt',
      'idx_folders_parentFolderId',
      'idx_folders_projectId',
      'idx_folders_userId',
      'idx_folders_userId_projectId_path',
    ]);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 2 });
    expect(tableExists('folders')).toBe(false);
    expect(indexesOn('folders')).toEqual([]);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'idx_folders_%'`).all()).toEqual([]);
    expect(db.prepare('SELECT * FROM "doc_mount_folders"').all()).toEqual([{ id: 'f1', name: 'Wardrobe' }]);
    expect(reportProgress).toHaveBeenLastCalledWith(1, 1, 'tables');
  });

  it('has nothing to do once it has run', async () => {
    createLegacyFoldersTable();
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without the table, and a run then changes nothing', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
    const result = await migration.run();
    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
  });
});
