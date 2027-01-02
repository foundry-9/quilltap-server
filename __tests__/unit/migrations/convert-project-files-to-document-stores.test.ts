/**
 * convert-project-files-to-document-stores-v1 (#726): stands down once the
 * mount index is split, builds each project's store in one transaction,
 * leaves a file it could not import where the app can still see it, keeps
 * non-UTF-8 text as bytes, and fails (to be tried again) when a project fails.
 *
 * Guards:
 *   - migrations/scripts/convert-project-files-to-document-stores.ts
 *   - migrations/lib/legacy-project-files.ts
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
    openMountIndexDbIfPresent: actual.openMountIndexDbIfPresent,
    openOrCreateMountIndexDb: jest.fn(() => {
      const { openOrCreateMountIndexFile } = jest.requireActual('../../../lib/database/backends/sqlite/mount-index-file');
      return openOrCreateMountIndexFile((global as Record<string, any>).__testMountIndexPath, mainDb());
    }),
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

import { convertProjectFilesToDocumentStoresMigration as migration } from '../../../migrations/scripts/convert-project-files-to-document-stores';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PROJECT_ID = 'project-1';

let tmpDir: string;
let filesDir: string;
let projectDir: string;
let archiveDir: string;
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

function writeProjectFile(relativePath: string, content: string | Buffer): void {
  const target = path.join(projectDir, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function storePaths(): string[] {
  return withMountDb((db) =>
    (db.prepare('SELECT relativePath FROM doc_mount_files ORDER BY relativePath').all() as Array<{ relativePath: string }>).map(
      (r) => r.relativePath
    )
  );
}

function storeCount(): number {
  return withMountDb((db) => (db.prepare('SELECT COUNT(*) AS n FROM doc_mount_points').get() as { n: number }).n);
}

/** Have the migration create its tables, by running it while the project has no directory yet. */
async function createMountIndexTables(): Promise<void> {
  fs.renameSync(projectDir, `${projectDir}.aside`);
  const result = await migration.run();
  expect(result.success).toBe(true);
  fs.renameSync(`${projectDir}.aside`, projectDir);
}

beforeEach(() => {
  // The mount index here is a plain database; with a pepper set the migration would key it.
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'convert-project-files-'));
  filesDir = path.join(tmpDir, 'files');
  projectDir = path.join(filesDir, PROJECT_ID);
  archiveDir = `${projectDir}_doc_store_archive`;
  fs.mkdirSync(projectDir, { recursive: true });
  mountPath = path.join(tmpDir, 'data', 'quilltap-mount-index.db');
  fs.mkdirSync(path.dirname(mountPath));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;

  mainDb = new Database(':memory:');
  mainDb.exec('CREATE TABLE "projects" ("id" TEXT PRIMARY KEY, "name" TEXT, "createdAt" TEXT)');
  mainDb.prepare('INSERT INTO projects (id, name, createdAt) VALUES (?, ?, ?)').run(PROJECT_ID, 'Lighthouse', '2026-01-01T00:00:00.000Z');
  (global as Record<string, unknown>).__testMainDb = mainDb;
});

afterEach(() => {
  mainDb.close();
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('convert-project-files-to-document-stores-v1', () => {
  it('imports a project directory into a store and archives it whole', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    writeProjectFile('art/cover.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(storePaths()).toEqual(['art/cover.png', 'notes.md']);
    expect(fs.existsSync(projectDir)).toBe(false);
    expect(fs.existsSync(path.join(archiveDir, 'notes.md'))).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('stands down when the mount index is already split', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    withMountDb((db) => {
      db.exec('CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "sha256" TEXT)');
      db.exec('CREATE TABLE "doc_mount_file_links" ("id" TEXT PRIMARY KEY, "fileId" TEXT)');
    });

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('stands down once the content split is recorded', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    mainDb.exec('CREATE TABLE "migrations_state" ("id" TEXT PRIMARY KEY)');
    mainDb.prepare('INSERT INTO migrations_state (id) VALUES (?)').run('add-doc-mount-file-links-v1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('leaves a file it could not import in the project directory', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    writeProjectFile('art/broken.bin', Buffer.from([1, 2, 3]));
    await createMountIndexTables();
    withMountDb((db) =>
      db.exec(`
        CREATE TRIGGER "refuse_broken" BEFORE INSERT ON "doc_mount_files"
        WHEN NEW.relativePath = 'art/broken.bin'
        BEGIN SELECT RAISE(ABORT, 'refused'); END;
      `)
    );

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.message).toContain('1 file(s) could not be imported');
    expect(storePaths()).toEqual(['notes.md']);
    // Nothing of the failed file is left in the store, not even its blob.
    expect(withMountDb((db) => (db.prepare('SELECT COUNT(*) AS n FROM doc_mount_blobs').get() as { n: number }).n)).toBe(0);
    expect(fs.existsSync(path.join(archiveDir, 'notes.md'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'notes.md'))).toBe(false);
    expect(fs.readFileSync(path.join(projectDir, 'art', 'broken.bin'))).toEqual(Buffer.from([1, 2, 3]));
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('keeps a text file that is not UTF-8 as a blob, bytes intact', async () => {
    const latin1 = Buffer.from('café au lait', 'latin1');
    writeProjectFile('menu.txt', latin1);

    expect((await migration.run()).success).toBe(true);

    const row = withMountDb((db) => db.prepare('SELECT fileType FROM doc_mount_files WHERE relativePath = ?').get('menu.txt')) as { fileType: string };
    expect(row.fileType).toBe('blob');
    const blob = withMountDb((db) => db.prepare('SELECT data FROM doc_mount_blobs WHERE relativePath = ?').get('menu.txt')) as { data: Buffer };
    expect(Buffer.from(blob.data)).toEqual(latin1);
    expect(withMountDb((db) => (db.prepare('SELECT COUNT(*) AS n FROM doc_mount_documents').get() as { n: number }).n)).toBe(0);
  });

  it('finishes the archiving of a run cut off after its store was committed', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    expect((await migration.run()).success).toBe(true);
    // The process died before the directory was archived.
    fs.renameSync(archiveDir, projectDir);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(storeCount()).toBe(1);
    expect(storePaths()).toEqual(['notes.md']);
    expect(fs.existsSync(projectDir)).toBe(false);
    expect(fs.existsSync(path.join(archiveDir, 'notes.md'))).toBe(true);
  });

  it('fails, with nothing built and the directory in place, when a project fails as a whole', async () => {
    writeProjectFile('notes.md', '# Notes\n');
    await createMountIndexTables();
    withMountDb((db) =>
      db.exec(`
        CREATE TRIGGER "refuse_link" BEFORE INSERT ON "project_doc_mount_links"
        BEGIN SELECT RAISE(ABORT, 'refused'); END;
      `)
    );

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(storeCount()).toBe(0);
    expect(storePaths()).toEqual([]);
    expect(fs.existsSync(path.join(projectDir, 'notes.md'))).toBe(true);
    expect(fs.existsSync(archiveDir)).toBe(false);
    await expect(migration.shouldRun()).resolves.toBe(true);

    // The next start, with the fault gone, converts the project.
    withMountDb((db) => db.exec('DROP TRIGGER "refuse_link"'));
    expect((await migration.run()).success).toBe(true);
    expect(storeCount()).toBe(1);
  });
});
