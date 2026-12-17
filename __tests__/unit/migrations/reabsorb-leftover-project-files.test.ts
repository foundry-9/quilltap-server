/**
 * reabsorb-leftover-project-files-v1 (#726): stands down once the mount index
 * is split, keeps a leftover file that differs from the stored copy beside
 * it, leaves a file it could not import where the app can still see it, and
 * fails (to be tried again) when a project fails.
 *
 * Guards:
 *   - migrations/scripts/reabsorb-leftover-project-files.ts
 *   - migrations/lib/legacy-project-files.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';
import { createHash } from 'crypto';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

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
    openMountIndexDbIfPresent: actual.openMountIndexDbIfPresent,
  };
});

jest.mock('../../../lib/paths', () => ({
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
}));

jest.mock('../../../lib/mount-index/converters', () => ({
  convertBufferToPlainText: jest.fn(async () => 'extracted text'),
}));

// Hand the migration the real driver by absolute path (the jest mapper only
// replaces the bare `better-sqlite3` specifier).
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import {
  reabsorbLeftoverProjectFilesMigration as migration,
  conflictPathFor,
} from '../../../migrations/scripts/reabsorb-leftover-project-files';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PROJECT_ID = 'project-1';
const STORE_ID = 'store-1';
const NOW = '2026-01-01T00:00:00.000Z';

// The mount index as it stood before the 4.5 content split.
const PRE_SPLIT_DDL = `
  CREATE TABLE "doc_mount_points" (
    "id" TEXT PRIMARY KEY, "name" TEXT, "mountType" TEXT, "fileCount" INTEGER DEFAULT 0,
    "totalSizeBytes" INTEGER DEFAULT 0, "lastScannedAt" TEXT, "updatedAt" TEXT
  );
  CREATE TABLE "doc_mount_folders" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "parentId" TEXT, "name" TEXT, "path" TEXT,
    "createdAt" TEXT, "updatedAt" TEXT
  );
  CREATE TABLE "doc_mount_files" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL, "fileName" TEXT,
    "fileType" TEXT, "sha256" TEXT, "fileSizeBytes" INTEGER, "lastModified" TEXT, "source" TEXT,
    "folderId" TEXT, "conversionStatus" TEXT, "conversionError" TEXT, "plainTextLength" INTEGER,
    "chunkCount" INTEGER, "createdAt" TEXT, "updatedAt" TEXT
  );
  CREATE UNIQUE INDEX "idx_doc_mount_files_mp_path" ON "doc_mount_files" ("mountPointId", "relativePath");
  CREATE TABLE "doc_mount_documents" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT, "fileName" TEXT, "fileType" TEXT,
    "content" TEXT, "contentSha256" TEXT, "plainTextLength" INTEGER, "folderId" TEXT,
    "lastModified" TEXT, "createdAt" TEXT, "updatedAt" TEXT
  );
  CREATE TABLE "doc_mount_blobs" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "relativePath" TEXT, "originalFileName" TEXT,
    "originalMimeType" TEXT, "storedMimeType" TEXT, "sizeBytes" INTEGER, "sha256" TEXT,
    "description" TEXT, "descriptionUpdatedAt" TEXT, "extractedText" TEXT, "extractedTextSha256" TEXT,
    "extractionStatus" TEXT, "extractionError" TEXT, "data" BLOB, "createdAt" TEXT, "updatedAt" TEXT
  );
`;

let tmpDir: string;
let filesDir: string;
let projectDir: string;
let mountPath: string;
let mainDb: any;
let savedPepper: string | undefined;

function withMountDb<T>(fn: (db: any) => T): T {
  const db = new Database(mountPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function sha(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

function writeLeftover(relativePath: string, content: string | Buffer): void {
  const target = path.join(projectDir, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

/** Put a text document in the store, as the first conversion left it. */
function storeDocument(relativePath: string, content: string): void {
  withMountDb((db) => {
    db.prepare(
      `INSERT INTO doc_mount_documents (id, mountPointId, relativePath, fileName, fileType, content, contentSha256, plainTextLength, lastModified, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'markdown', ?, ?, ?, ?, ?, ?)`
    ).run(`d-${relativePath}`, STORE_ID, relativePath, path.basename(relativePath), content, sha(content), content.length, NOW, NOW, NOW);
    db.prepare(
      `INSERT INTO doc_mount_files (id, mountPointId, relativePath, fileName, fileType, sha256, fileSizeBytes, lastModified, source, conversionStatus, chunkCount, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 'markdown', ?, ?, ?, 'database', 'converted', 0, ?, ?)`
    ).run(`f-${relativePath}`, STORE_ID, relativePath, path.basename(relativePath), sha(content), Buffer.byteLength(content), NOW, NOW, NOW);
  });
}

function storedContent(): Record<string, string> {
  return withMountDb((db) =>
    Object.fromEntries(
      (db.prepare('SELECT relativePath, content FROM doc_mount_documents ORDER BY relativePath').all() as Array<{ relativePath: string; content: string }>).map(
        (r) => [r.relativePath, r.content]
      )
    )
  );
}

function storePaths(): string[] {
  return withMountDb((db) =>
    (db.prepare('SELECT relativePath FROM doc_mount_files ORDER BY relativePath').all() as Array<{ relativePath: string }>).map((r) => r.relativePath)
  );
}

beforeEach(() => {
  // The mount index here is a plain database; with a pepper set the migration would key it.
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reabsorb-project-files-'));
  filesDir = path.join(tmpDir, 'files');
  projectDir = path.join(filesDir, PROJECT_ID);
  fs.mkdirSync(projectDir, { recursive: true });
  // The first conversion's archive is already there.
  fs.mkdirSync(`${projectDir}_doc_store_archive`);
  mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;

  withMountDb((db) => {
    db.exec(PRE_SPLIT_DDL);
    db.prepare(`INSERT INTO doc_mount_points (id, name, mountType) VALUES (?, 'Project Files: Lighthouse', 'database')`).run(STORE_ID);
  });

  mainDb = new Database(':memory:');
  mainDb.exec('CREATE TABLE "projects" ("id" TEXT PRIMARY KEY, "officialMountPointId" TEXT)');
  mainDb.prepare('INSERT INTO projects (id, officialMountPointId) VALUES (?, ?)').run(PROJECT_ID, STORE_ID);
  (global as Record<string, unknown>).__testMainDb = mainDb;
});

afterEach(() => {
  mainDb.close();
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('conflictPathFor', () => {
  it('names the copy beside the original, numbering from the second', () => {
    expect(conflictPathFor('notes.md', 1)).toBe('notes (project folder copy).md');
    expect(conflictPathFor('Drafts/notes.md', 2)).toBe('Drafts/notes (project folder copy 2).md');
    expect(conflictPathFor('README', 1)).toBe('README (project folder copy)');
  });
});

describe('reabsorb-leftover-project-files-v1', () => {
  it('imports a leftover file the store lacks and archives the directory', async () => {
    writeLeftover('Drafts/new.md', '# New\n');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(storedContent()).toEqual({ 'Drafts/new.md': '# New\n' });
    expect(fs.existsSync(projectDir)).toBe(false);
    expect(fs.existsSync(path.join(`${projectDir}_doc_store_archive_v2`, 'Drafts', 'new.md'))).toBe(true);
  });

  it('stands down when the mount index is already split', async () => {
    writeLeftover('notes.md', '# Notes\n');
    withMountDb((db) => db.exec('CREATE TABLE "doc_mount_file_links" ("id" TEXT PRIMARY KEY)'));

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('skips a leftover file the store already holds byte for byte', async () => {
    storeDocument('notes.md', '# Notes\n');
    writeLeftover('notes.md', '# Notes\n');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(storePaths()).toEqual(['notes.md']);
    expect(fs.existsSync(projectDir)).toBe(false);
  });

  it('keeps a leftover file that differs from the stored copy beside it', async () => {
    storeDocument('notes.md', '# Notes\n\nThe older text.\n');
    writeLeftover('notes.md', '# Notes\n\nThe newer text, written to the folder.\n');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 differed from the stored copy');
    expect(storedContent()).toEqual({
      'notes (project folder copy).md': '# Notes\n\nThe newer text, written to the folder.\n',
      'notes.md': '# Notes\n\nThe older text.\n',
    });
    expect(fs.existsSync(projectDir)).toBe(false);
  });

  it('leaves a file it could not import in the project directory', async () => {
    writeLeftover('good.md', '# Good\n');
    writeLeftover('broken.md', '# Broken\n');
    withMountDb((db) =>
      db.exec(`
        CREATE TRIGGER "refuse_broken" BEFORE INSERT ON "doc_mount_files"
        WHEN NEW.relativePath = 'broken.md'
        BEGIN SELECT RAISE(ABORT, 'refused'); END;
      `)
    );

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 could not be imported');
    // Nothing of the failed file is left in the store, not even its document row.
    expect(storedContent()).toEqual({ 'good.md': '# Good\n' });
    expect(fs.existsSync(path.join(projectDir, 'broken.md'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'good.md'))).toBe(false);
    expect(fs.existsSync(path.join(`${projectDir}_doc_store_archive_v2`, 'good.md'))).toBe(true);
  });

  it('keeps a text file that is not UTF-8 as a blob, bytes intact', async () => {
    const latin1 = Buffer.from('café au lait', 'latin1');
    writeLeftover('menu.txt', latin1);

    expect((await migration.run()).success).toBe(true);

    const blob = withMountDb((db) => db.prepare('SELECT data FROM doc_mount_blobs WHERE relativePath = ?').get('menu.txt')) as { data: Buffer };
    expect(Buffer.from(blob.data)).toEqual(latin1);
    expect(storedContent()).toEqual({});
  });

  it('fails, with the store untouched and the directory in place, when a project fails as a whole', async () => {
    writeLeftover('new.md', '# New\n');
    withMountDb((db) =>
      db.exec(`
        CREATE TRIGGER "refuse_totals" BEFORE UPDATE ON "doc_mount_points"
        BEGIN SELECT RAISE(ABORT, 'refused'); END;
      `)
    );

    const result = await migration.run();

    expect(migration.resumable).toBe(true);
    expect(result.success).toBe(false);
    expect(storePaths()).toEqual([]);
    expect(fs.existsSync(path.join(projectDir, 'new.md'))).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
