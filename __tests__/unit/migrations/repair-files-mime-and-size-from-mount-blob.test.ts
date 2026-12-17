/**
 * repair-files-mime-and-size-from-mount-blob v1 and v2 (#713): a mount index
 * that holds no blob table is "nothing to do", not a thrown prepare.
 *
 * Guards: migrations/scripts/repair-files-mime-and-size-from-mount-blob.ts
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

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn(() => true),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
}));

// Hand the migration the real driver by absolute path (the jest mapper only
// replaces the bare `better-sqlite3` specifier).
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import {
  repairFilesMimeAndSizeFromMountBlobMigration,
  repairFilesMimeAndSizeFromMountBlobV2Migration,
} from '../../../migrations/scripts/repair-files-mime-and-size-from-mount-blob';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let tmpDir: string;
let mainDb: any;
let mountDb: any;
let savedPepper: string | undefined;

function fileRow(): { mimeType: string; size: number } {
  return mainDb.prepare(`SELECT mimeType, size FROM "files" WHERE id = 'f1'`).get();
}

beforeEach(() => {
  // The mount index here is a plain database; with a pepper set the migration would key it.
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-files-mime-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;

  mainDb = new Database(':memory:');
  mainDb.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "mimeType" TEXT, "size" INTEGER, "storageKey" TEXT, "updatedAt" TEXT)');
  mainDb.prepare(`INSERT INTO "files" (id, mimeType, size, storageKey) VALUES ('f1', 'image/png', 900, 'mount-blob:mount-1:blob-1')`).run();
  (global as Record<string, unknown>).__testMainDb = mainDb;

  mountDb = new Database(mountPath);
  mountDb.exec('CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY)');
});

afterEach(() => {
  mainDb.close();
  mountDb.close();
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe.each([
  ['v1', repairFilesMimeAndSizeFromMountBlobMigration],
  ['v2', repairFilesMimeAndSizeFromMountBlobV2Migration],
])('repair-files-mime-and-size-from-mount-blob %s', (_label, migration) => {
  it('has nothing to do, and does not throw, when the mount index has no blob table', async () => {
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    expect(fileRow()).toEqual({ mimeType: 'image/png', size: 900 });
  });

  it('takes the MIME type and size from the blob when there is one', async () => {
    mountDb.exec('CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "storedMimeType" TEXT, "sizeBytes" INTEGER)');
    mountDb.prepare(`INSERT INTO "doc_mount_blobs" (id, storedMimeType, sizeBytes) VALUES ('blob-1', 'image/webp', 120)`).run();

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(fileRow()).toEqual({ mimeType: 'image/webp', size: 120 });
  });
});
