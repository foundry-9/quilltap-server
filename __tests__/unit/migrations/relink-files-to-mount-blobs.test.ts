/**
 * relink-files-to-mount-blobs-v1 (#751, #713), against real databases: the
 * pass reads blobs by store and path, the mount index's pre-4.5 shape, and
 * stands down on any other shape instead of failing on a missing column or
 * table.
 *
 * Guards: migrations/scripts/relink-files-to-mount-blobs.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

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
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
}));

jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import { relinkFilesToMountBlobsMigration as migration } from '../../../migrations/scripts/relink-files-to-mount-blobs';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PROJECT = 'aaaaaaaa-0000-4000-8000-000000000001';
const MP = 'mount-1';

let tmpDir: string;
let mainDb: any;
let mountDb: any;
let savedPepper: string | undefined;

function storageKey(id: string): string {
  return (mainDb.prepare('SELECT storageKey FROM files WHERE id = ?').get(id) as { storageKey: string }).storageKey;
}

beforeEach(() => {
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-relink-migration-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  mainDb = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = mainDb;
  mainDb.exec(`
    CREATE TABLE "projects" ("id" TEXT PRIMARY KEY, "officialMountPointId" TEXT);
    CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "sha256" TEXT, "storageKey" TEXT, "updatedAt" TEXT);
  `);
  mainDb.prepare('INSERT INTO projects (id, officialMountPointId) VALUES (?, ?)').run(PROJECT, MP);
  mainDb.prepare('INSERT INTO files (id, sha256, storageKey) VALUES (?, ?, ?)').run('f1', 'sha-1', `${PROJECT}/x.png`);
  mountDb = new Database(mountPath);
  mountDb.exec('CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY, "mountType" TEXT, "storeType" TEXT)');
});

afterEach(() => {
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  mainDb.close();
  mountDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('relink-files-to-mount-blobs-v1', () => {
  it('relinks a project file to its blob on the pre-split mount index', async () => {
    mountDb.exec(`
      CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT);
      CREATE TABLE "doc_mount_blobs" (
        "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT, "sha256" TEXT
      );
    `);
    mountDb.prepare('INSERT INTO doc_mount_blobs (id, mountPointId, relativePath, sha256) VALUES (?, ?, ?, ?)').run(
      'blob-1', MP, 'x.png', 'sha-1',
    );

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(storageKey('f1')).toBe(`mount-blob:${MP}:blob-1`);
  });

  it('stands down on the split mount index, where blobs have no path (#751)', async () => {
    mountDb.exec(`
      CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "sha256" TEXT);
      CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT, "sha256" TEXT);
    `);

    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(storageKey('f1')).toBe(`${PROJECT}/x.png`);
  });

  it('stands down on a mount index that has no content tables (#713)', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(storageKey('f1')).toBe(`${PROJECT}/x.png`);
  });

  it('does not need the project link table when every project names its store (#713)', async () => {
    mountDb.exec(`
      CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT);
      CREATE TABLE "doc_mount_blobs" (
        "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT, "sha256" TEXT
      );
    `);
    mainDb.prepare('INSERT INTO projects (id, officialMountPointId) VALUES (?, NULL)').run(
      'bbbbbbbb-0000-4000-8000-000000000002',
    );

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
  });
});
