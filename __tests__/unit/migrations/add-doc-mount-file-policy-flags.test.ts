/**
 * add-doc-mount-file-policy-flags-v1 (#738, #713): the ledger, not the
 * columns, says when the frontmatter backfill is done, and the backfill only
 * ever closes a flag.
 *
 * Guards: migrations/scripts/add-doc-mount-file-policy-flags.ts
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

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
}));

// Hand the migration the real driver by absolute path (the jest mapper only
// replaces the bare `better-sqlite3` specifier).
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import { addDocMountFilePolicyFlagsMigration as migration } from '../../../migrations/scripts/add-doc-mount-file-policy-flags';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const POLICY_COLUMNS = `
  "allowEmbed" INTEGER NOT NULL DEFAULT 1,
  "allowCharacterRead" INTEGER NOT NULL DEFAULT 1,
  "allowCharacterWrite" INTEGER NOT NULL DEFAULT 1,`;

// character_read is the master gate: closing it closes the other two.
const CLOSED = '---\ncharacter_read: false\n---\n\nKeep out.\n';
const OPEN = '# Notes\n\nNothing to hide.\n';

let tmpDir: string;
let storeDir: string;
let dbPath: string;
let savedPepper: string | undefined;

function withDb<T>(fn: (db: any) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Build a mount index with one folder-backed store; `withColumns` decides whether the policy columns already exist. */
function buildIndex(withColumns: boolean): void {
  withDb((db) => {
    db.exec(`
      CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY, "basePath" TEXT);
      CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY, "fileType" TEXT, "source" TEXT);
      CREATE TABLE "doc_mount_file_links" (
        "id" TEXT PRIMARY KEY, "fileId" TEXT, "mountPointId" TEXT, "relativePath" TEXT,${withColumns ? POLICY_COLUMNS : ''}
        "updatedAt" TEXT
      );
      CREATE TABLE "doc_mount_documents" ("id" TEXT PRIMARY KEY, "fileId" TEXT, "content" TEXT);
      CREATE TABLE "doc_mount_chunks" ("id" TEXT PRIMARY KEY, "linkId" TEXT, "embedding" BLOB);
    `);
    db.prepare('INSERT INTO doc_mount_points (id, basePath) VALUES (?, ?)').run('mp', storeDir);
  });
}

function addDocument(id: string, source: 'filesystem' | 'database', content: string): void {
  withDb((db) => {
    db.prepare('INSERT INTO doc_mount_files (id, fileType, source) VALUES (?, ?, ?)').run(`f-${id}`, 'markdown', source);
    db.prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath) VALUES (?, ?, ?, ?)').run(id, `f-${id}`, 'mp', `${id}.md`);
    db.prepare('INSERT INTO doc_mount_chunks (id, linkId, embedding) VALUES (?, ?, ?)').run(`c-${id}`, id, Buffer.from([1, 2, 3]));
    if (source === 'database') {
      db.prepare('INSERT INTO doc_mount_documents (id, fileId, content) VALUES (?, ?, ?)').run(`d-${id}`, `f-${id}`, content);
    }
  });
  if (source === 'filesystem') fs.writeFileSync(path.join(storeDir, `${id}.md`), content);
}

function flagsOf(id: string): { allowEmbed: number; allowCharacterRead: number; allowCharacterWrite: number } {
  return withDb((db) =>
    db.prepare('SELECT allowEmbed, allowCharacterRead, allowCharacterWrite FROM doc_mount_file_links WHERE id = ?').get(id)
  );
}

function hasEmbedding(id: string): boolean {
  return withDb((db) => (db.prepare('SELECT embedding FROM doc_mount_chunks WHERE linkId = ?').get(id) as { embedding: Buffer | null }).embedding !== null);
}

beforeEach(() => {
  // The fixture is a plain database; with a pepper set the migration would key it.
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-flags-'));
  storeDir = path.join(tmpDir, 'store');
  fs.mkdirSync(storeDir);
  dbPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = dbPath;
});

afterEach(() => {
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('add-doc-mount-file-policy-flags-v1', () => {
  it('adds the columns and closes what each document\'s frontmatter closes', async () => {
    buildIndex(false);
    addDocument('closed-file', 'filesystem', CLOSED);
    addDocument('closed-doc', 'database', CLOSED);
    addDocument('open-file', 'filesystem', OPEN);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(flagsOf('closed-file')).toEqual({ allowEmbed: 0, allowCharacterRead: 0, allowCharacterWrite: 0 });
    expect(flagsOf('closed-doc')).toEqual({ allowEmbed: 0, allowCharacterRead: 0, allowCharacterWrite: 0 });
    expect(flagsOf('open-file')).toEqual({ allowEmbed: 1, allowCharacterRead: 1, allowCharacterWrite: 1 });
    expect(hasEmbedding('closed-file')).toBe(false);
    expect(hasEmbedding('closed-doc')).toBe(false);
    expect(hasEmbedding('open-file')).toBe(true);
  });

  it('still backfills when the columns already exist', async () => {
    // A run cut off after the adds, or columns added by another migration's
    // schema alignment: every flag sits at the permissive default.
    buildIndex(true);
    addDocument('closed-file', 'filesystem', CLOSED);
    addDocument('closed-doc', 'database', CLOSED);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(flagsOf('closed-file')).toEqual({ allowEmbed: 0, allowCharacterRead: 0, allowCharacterWrite: 0 });
    expect(flagsOf('closed-doc')).toEqual({ allowEmbed: 0, allowCharacterRead: 0, allowCharacterWrite: 0 });
    expect(hasEmbedding('closed-file')).toBe(false);
  });

  it('never opens a flag that is already closed', async () => {
    buildIndex(true);
    addDocument('closed-elsewhere', 'filesystem', OPEN);
    withDb((db) =>
      db.prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 0, allowCharacterWrite = 0 WHERE id = ?').run('closed-elsewhere')
    );

    expect((await migration.run()).success).toBe(true);

    expect(flagsOf('closed-elsewhere')).toEqual({ allowEmbed: 1, allowCharacterRead: 0, allowCharacterWrite: 0 });
    expect(hasEmbedding('closed-elsewhere')).toBe(true);
  });

  it('has nothing to do without the link table', async () => {
    withDb((db) => db.exec('CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY)'));

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
