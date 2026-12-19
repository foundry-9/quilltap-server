/**
 * add-doc-mount-link-groups-v1 (#731), against real databases.
 *
 * The orphan sweep deletes content rows no link references. A blob a
 * main-database `files` row still names by its `mount-blob:` storage key has
 * no link and is not an orphan: it must survive.
 *
 * Guards: migrations/scripts/add-doc-mount-link-groups.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  const Database = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    tableExists: actual.tableExists,
    columnExists: actual.columnExists,
    openMountIndexDbIfPresent: jest.fn(() => {
      const mountPath = (global as Record<string, unknown>).__testMountIndexPath as string;
      return require('fs').existsSync(mountPath) ? new Database(mountPath) : null;
    }),
  };
});

import { addDocMountLinkGroupsMigration as migration } from '../../../migrations/scripts/add-doc-mount-link-groups';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MP = 'mount-1';

let tmpDir: string;
let mainDb: any;
let mountDb: any;

function addContent(fileId: string, opts: { blobId?: string; documentId?: string; linked?: boolean }): void {
  mountDb.prepare('INSERT INTO doc_mount_files (id, sha256, fileSizeBytes) VALUES (?, ?, 10)').run(fileId, `sha-${fileId}`);
  if (opts.blobId) {
    mountDb.prepare('INSERT INTO doc_mount_blobs (id, fileId, data) VALUES (?, ?, ?)').run(opts.blobId, fileId, Buffer.from('x'));
  }
  if (opts.documentId) {
    mountDb.prepare('INSERT INTO doc_mount_documents (id, fileId, content) VALUES (?, ?, ?)').run(opts.documentId, fileId, 'text');
  }
  if (opts.linked) {
    mountDb
      .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath) VALUES (?, ?, ?, ?)')
      .run(`link-${fileId}`, fileId, MP, `${fileId}.bin`);
  }
}

function contentIds(): string[] {
  return (mountDb.prepare('SELECT id FROM doc_mount_files ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-link-groups-migration-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  mainDb = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = mainDb;
  mountDb = new Database(mountPath);
  mountDb.exec(`
    CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "sha256" TEXT, "fileSizeBytes" INTEGER);
    CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT, "data" BLOB);
    CREATE TABLE "doc_mount_documents" ("id" TEXT PRIMARY KEY, "fileId" TEXT, "content" TEXT);
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT, "mountPointId" TEXT, "relativePath" TEXT
    );
  `);
});

afterEach(() => {
  mainDb.close();
  mountDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('add-doc-mount-link-groups-v1', () => {
  it('adds the column and collects content rows nothing references', async () => {
    addContent('linked', { blobId: 'b-linked', linked: true });
    addContent('orphan-blob', { blobId: 'b-orphan' });
    addContent('orphan-doc', { documentId: 'd-orphan' });

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(2);
    expect(contentIds()).toEqual(['linked']);
    expect(mountDb.prepare('SELECT COUNT(*) AS n FROM doc_mount_blobs').get().n).toBe(1);
    expect(mountDb.prepare('SELECT COUNT(*) AS n FROM doc_mount_documents').get().n).toBe(0);
    const columns = (mountDb.prepare('PRAGMA table_info("doc_mount_file_links")').all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toContain('linkGroupId');
  });

  it('keeps a blob with no link that a files row still names (#731)', async () => {
    mainDb.exec('CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "storageKey" TEXT)');
    mainDb.prepare('INSERT INTO files (id, storageKey) VALUES (?, ?)').run('f1', `mount-blob:${MP}:b-served`);
    mainDb.prepare('INSERT INTO files (id, storageKey) VALUES (?, ?)').run('f2', '_general/on-disk.webp');
    mainDb.prepare('INSERT INTO files (id, storageKey) VALUES (?, ?)').run('f3', `mount-blob:${MP}:b-gone-already`);
    addContent('served', { blobId: 'b-served' });
    addContent('orphan', { blobId: 'b-orphan' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(contentIds()).toEqual(['served']);
    expect(mountDb.prepare('SELECT id FROM doc_mount_blobs').all()).toEqual([{ id: 'b-served' }]);
    expect(result.message).toMatch(/kept 1 with no link/);
  });

  it('runs with no files table in the main database', async () => {
    addContent('orphan', { blobId: 'b-orphan' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(contentIds()).toEqual([]);
  });
});
