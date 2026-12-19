/**
 * add-doc-mount-file-links-v1 (the content / link split), against a real
 * pre-split mount index.
 *
 *   - #718: the split is atomic, pairs a blob or document with its file row
 *     by exact path, finishes a run an earlier build left half-done, and
 *     refuses to drop a table when a row would be lost.
 *   - 4.20: a blob or document 4.3.x stored with no file row (the
 *     `doc_write_blob` tool, the `.qtap` import) is given one and carried
 *     over, instead of stopping every start.
 *   - #728: a PDF or DOCX blob's caption and extracted text reach its link.
 *
 * Guards: migrations/scripts/add-doc-mount-file-links.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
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

// The jest moduleNameMapper replaces the bare name with a no-op mock; hand the
// migration the real binding by absolute path.
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import {
  addDocMountFileLinksMigration as migration,
  assignContentRowsToFiles,
} from '../../../migrations/scripts/add-doc-mount-file-links';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MP = 'mount-1';
const TS = '2026-02-01T00:00:00.000Z';

let tmpDir: string;
let mountPath: string;
let db: any;
let savedPepper: string | undefined;

/** The mount index as 4.3.x left it. */
const PRE_SPLIT_DDL = `
  CREATE TABLE "doc_mount_points" ("id" TEXT PRIMARY KEY, "name" TEXT);
  CREATE TABLE "doc_mount_files" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL, "fileType" TEXT NOT NULL, "sha256" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL, "lastModified" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'filesystem', "folderId" TEXT,
    "conversionStatus" TEXT NOT NULL DEFAULT 'pending', "conversionError" TEXT,
    "plainTextLength" INTEGER, "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  );
  CREATE UNIQUE INDEX "idx_doc_mount_files_mp_path" ON "doc_mount_files" ("mountPointId", "relativePath");
  CREATE TABLE "doc_mount_documents" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL, "fileType" TEXT NOT NULL, "content" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL, "plainTextLength" INTEGER NOT NULL, "folderId" TEXT,
    "lastModified" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  );
  CREATE UNIQUE INDEX "idx_doc_mount_documents_mp_path" ON "doc_mount_documents" ("mountPointId", "relativePath");
  CREATE TABLE "doc_mount_blobs" (
    "id" TEXT PRIMARY KEY, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL, "originalMimeType" TEXT NOT NULL, "storedMimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL, "sha256" TEXT NOT NULL, "description" TEXT NOT NULL DEFAULT '',
    "descriptionUpdatedAt" TEXT, "extractedText" TEXT, "extractedTextSha256" TEXT,
    "extractionStatus" TEXT NOT NULL DEFAULT 'none', "extractionError" TEXT,
    "data" BLOB NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  );
  CREATE UNIQUE INDEX "idx_doc_mount_blobs_mp_path" ON "doc_mount_blobs" ("mountPointId", "relativePath");
  CREATE TABLE "doc_mount_chunks" (
    "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL, "content" TEXT NOT NULL, "tokenCount" INTEGER NOT NULL,
    "headingContext" TEXT, "embedding" BLOB, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
  );
`;

function addFile(id: string, relativePath: string, fileType: string, source = 'database'): void {
  db.prepare(
    `INSERT INTO doc_mount_files (id, mountPointId, relativePath, fileName, fileType, sha256, fileSizeBytes,
       lastModified, source, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 10, ?, ?, ?, ?)`,
  ).run(id, MP, relativePath, path.posix.basename(relativePath), fileType, `sha-${id}`, TS, source, TS, TS);
}

function addBlob(id: string, relativePath: string, extra: { description?: string; extractedText?: string } = {}): void {
  db.prepare(
    `INSERT INTO doc_mount_blobs (id, mountPointId, relativePath, originalFileName, originalMimeType, storedMimeType,
       sizeBytes, sha256, description, extractedText, extractionStatus, data, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, 'application/octet-stream', 'application/octet-stream', 10, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, MP, relativePath, path.posix.basename(relativePath), `sha-${id}`,
    extra.description ?? '', extra.extractedText ?? null, extra.extractedText ? 'converted' : 'none',
    Buffer.from(`bytes of ${id}`), TS, TS,
  );
}

function addDocument(id: string, relativePath: string, content: string): void {
  db.prepare(
    `INSERT INTO doc_mount_documents (id, mountPointId, relativePath, fileName, fileType, content, contentSha256,
       plainTextLength, lastModified, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, 'markdown', ?, ?, ?, ?, ?, ?)`,
  ).run(id, MP, relativePath, path.posix.basename(relativePath), content, `sha-${id}`, content.length, TS, TS, TS);
}

function addChunk(id: string, fileId: string): void {
  db.prepare(
    `INSERT INTO doc_mount_chunks (id, fileId, mountPointId, chunkIndex, content, tokenCount, createdAt, updatedAt)
     VALUES (?, ?, ?, 0, 'chunk text', 2, ?, ?)`,
  ).run(id, fileId, MP, TS, TS);
}

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

function tables(): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>)
    .map((r) => r.name);
}

beforeEach(() => {
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-file-links-migration-'));
  mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  db = new Database(mountPath);
  db.exec(PRE_SPLIT_DDL);
  db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run(MP, 'Store');
});

afterEach(() => {
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('add-doc-mount-file-links-v1', () => {
  it('splits files into content and link rows and carries documents, blobs and chunks', async () => {
    addFile('f-doc', 'notes/a.md', 'markdown');
    addDocument('d1', 'notes/a.md', '# A');
    addChunk('c1', 'f-doc');
    addFile('f-img', 'pics/a.webp', 'blob');
    addBlob('b1', 'pics/a.webp', { description: 'A lighthouse.' });

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(columns('doc_mount_files')).not.toContain('mountPointId');
    expect(columns('doc_mount_chunks')).toContain('linkId');
    const links = db.prepare('SELECT id, fileId, relativePath, description FROM doc_mount_file_links ORDER BY relativePath').all();
    expect(links.map((l: any) => l.relativePath)).toEqual(['notes/a.md', 'pics/a.webp']);
    expect(links[1].description).toBe('A lighthouse.');
    expect(db.prepare('SELECT fileId FROM doc_mount_documents WHERE id = ?').get('d1').fileId).toBe('f-doc');
    expect(db.prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?').get('b1').fileId).toBe('f-img');
    expect(db.prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').get('c1').linkId).toBe(links[0].id);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('carries the caption and extracted text of a PDF blob to its link (#728)', async () => {
    addFile('f-pdf', 'papers/report.pdf', 'pdf');
    addBlob('b-pdf', 'papers/report.pdf', { description: 'Quarterly figures.', extractedText: 'Revenue rose.' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    const link = db.prepare('SELECT description, extractedText, extractionStatus FROM doc_mount_file_links').get();
    expect(link).toEqual({
      description: 'Quarterly figures.',
      extractedText: 'Revenue rose.',
      extractionStatus: 'converted',
    });
  });

  it('keeps two files whose paths differ only by case (#718)', async () => {
    addFile('f-lower', 'pic.webp', 'blob');
    addFile('f-upper', 'Pic.webp', 'blob');
    addBlob('b-lower', 'pic.webp');
    addBlob('b-upper', 'Pic.webp');
    addFile('f-doc-lower', 'note.md', 'markdown');
    addFile('f-doc-upper', 'Note.md', 'markdown');
    addDocument('d-lower', 'note.md', 'lower');
    addDocument('d-upper', 'Note.md', 'upper');

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(db.prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?').get('b-lower').fileId).toBe('f-lower');
    expect(db.prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?').get('b-upper').fileId).toBe('f-upper');
    expect(db.prepare('SELECT fileId FROM doc_mount_documents WHERE id = ?').get('d-upper').fileId).toBe('f-doc-upper');
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get().n).toBe(4);
  });

  it('keeps a blob that has no file row, giving it one (#718)', async () => {
    addFile('f-img', 'pics/a.webp', 'blob');
    addBlob('b1', 'pics/a.webp');
    addBlob('b-orphan', 'pics/no-file-row.webp', { description: 'A gull.' });

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_blobs').get().n).toBe(2);
    const link = db.prepare(
      'SELECT fileId, fileName, folderId, description, conversionStatus, chunkCount FROM doc_mount_file_links WHERE relativePath = ?',
    ).get('pics/no-file-row.webp');
    expect(link).toMatchObject({
      fileName: 'no-file-row.webp',
      folderId: null,
      description: 'A gull.',
      conversionStatus: 'skipped',
      chunkCount: 0,
    });
    expect(db.prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?').get('b-orphan').fileId).toBe(link.fileId);
    expect(db.prepare('SELECT sha256, fileSizeBytes, fileType, source FROM doc_mount_files WHERE id = ?').get(link.fileId))
      .toEqual({ sha256: 'sha-b-orphan', fileSizeBytes: 10, fileType: 'blob', source: 'database' });
  });

  it('keeps a document that has no file row, giving it one from its own columns', async () => {
    addFile('f-doc', 'notes/a.md', 'markdown');
    addDocument('d1', 'notes/a.md', '# A');
    addDocument('d-orphan', 'notes/b.md', '# Bée');

    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const link = db.prepare(
      'SELECT fileId, fileName, conversionStatus, plainTextLength FROM doc_mount_file_links WHERE relativePath = ?',
    ).get('notes/b.md');
    expect(link).toMatchObject({ fileName: 'b.md', conversionStatus: 'converted', plainTextLength: 5 });
    expect(db.prepare('SELECT fileId FROM doc_mount_documents WHERE id = ?').get('d-orphan').fileId).toBe(link.fileId);
    expect(db.prepare('SELECT sha256, fileSizeBytes, fileType FROM doc_mount_files WHERE id = ?').get(link.fileId))
      .toEqual({ sha256: 'sha-d-orphan', fileSizeBytes: Buffer.byteLength('# Bée'), fileType: 'markdown' });
  });

  it('carries over a blob 4.3.1 doc_write_blob stored with no file row, at the first start', async () => {
    // An ordinary upload: 4.3.1's upload route wrote the blob and its mirror file row.
    addFile('f-upload', 'images/upload.webp', 'blob');
    addBlob('b-upload', 'images/upload.webp');
    // Exactly the INSERT 4.3.1's DocMountBlobsRepository.create ran for
    // doc_write_blob (and the .qtap import), with no mirror file row.
    const insertBlob = db.prepare(
      `INSERT INTO doc_mount_blobs (id, mountPointId, relativePath, originalFileName, originalMimeType,
         storedMimeType, sizeBytes, sha256, description, descriptionUpdatedAt, data, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertBlob.run(
      'b-tool', MP, 'sketches/lighthouse.webp', 'lighthouse.png', 'image/png', 'image/webp', 3, 'sha-tool',
      'A sketch', TS, Buffer.from('xyz'), TS, TS,
    );
    // An imported PDF blob whose text 4.3.1 extracted, also with no file row.
    insertBlob.run(
      'b-pdf', MP, 'papers/Report.PDF', 'Report.PDF', 'application/pdf', 'application/pdf', 4, 'sha-pdf',
      '', null, Buffer.from('%PDF'), TS, TS,
    );
    db.prepare(`UPDATE doc_mount_blobs SET extractedText = 'Revenue rose.', extractionStatus = 'converted' WHERE id = ?`)
      .run('b-pdf');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(false);
    const links = db.prepare(
      `SELECT l.relativePath, l.fileName, l.description, l.extractedText, l.conversionStatus, l.plainTextLength,
              f.fileType, f.sha256, f.fileSizeBytes, b.id AS blobId
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
         JOIN doc_mount_blobs b ON b.fileId = l.fileId
        ORDER BY l.relativePath`,
    ).all();
    expect(links).toEqual([
      {
        relativePath: 'images/upload.webp', fileName: 'upload.webp', description: '', extractedText: null,
        conversionStatus: 'pending', plainTextLength: null, fileType: 'blob', sha256: 'sha-f-upload',
        fileSizeBytes: 10, blobId: 'b-upload',
      },
      {
        relativePath: 'papers/Report.PDF', fileName: 'Report.PDF', description: '', extractedText: 'Revenue rose.',
        conversionStatus: 'converted', plainTextLength: 13, fileType: 'pdf', sha256: 'sha-pdf',
        fileSizeBytes: 4, blobId: 'b-pdf',
      },
      {
        relativePath: 'sketches/lighthouse.webp', fileName: 'lighthouse.webp', description: 'A sketch',
        extractedText: null, conversionStatus: 'skipped', plainTextLength: null, fileType: 'blob',
        sha256: 'sha-tool', fileSizeBytes: 3, blobId: 'b-tool',
      },
    ]);
    expect(result.message).toMatch(/made 2 file row\(s\) for content that had none/);
  });

  it('leaves the mount index untouched when a row cannot be paired, and says so (#718)', async () => {
    // Two file rows whose paths differ only by case, neither claimed by a
    // blob, and a blob whose path matches both loosely and neither exactly.
    addFile('f-lower', 'pics/a.webp', 'blob');
    addFile('f-upper', 'pics/A.webp', 'blob');
    addBlob('b-ambiguous', 'PICS/A.WEBP');
    const before = tables();

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/doc_mount_blobs.*no doc_mount_files row/);
    expect(columns('doc_mount_files')).toContain('mountPointId');
    expect(columns('doc_mount_blobs')).toContain('mountPointId');
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_files').get().n).toBe(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_blobs').get().n).toBe(1);
    expect(tables().filter((t) => !before.includes(t))).toEqual(['doc_mount_file_links']);

    // Once the stray row is dealt with, the same split completes.
    db.prepare('DELETE FROM doc_mount_blobs WHERE id = ?').run('b-ambiguous');
    const second = await migration.run();
    expect(second.success).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get().n).toBe(2);
  });

  it('finishes a split an earlier build left after its link step (#718)', async () => {
    addFile('f-doc', 'notes/a.md', 'markdown');
    addDocument('d1', 'notes/a.md', '# A');
    addChunk('c1', 'f-doc');
    addFile('f-pdf', 'papers/report.pdf', 'pdf');
    addBlob('b-pdf', 'papers/report.pdf', { description: 'Kept caption.' });

    // What the earlier build committed before failing: the link table with a
    // link per file, a leftover `_new` table, and the chunks already rekeyed.
    db.exec(`
      CREATE TABLE "doc_mount_file_links" (
        "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL,
        "relativePath" TEXT NOT NULL, "fileName" TEXT NOT NULL, "folderId" TEXT,
        "originalFileName" TEXT, "originalMimeType" TEXT, "description" TEXT NOT NULL DEFAULT '',
        "descriptionUpdatedAt" TEXT, "conversionStatus" TEXT NOT NULL DEFAULT 'pending',
        "conversionError" TEXT, "plainTextLength" INTEGER, "extractedText" TEXT,
        "extractedTextSha256" TEXT, "extractionStatus" TEXT NOT NULL DEFAULT 'none',
        "extractionError" TEXT, "chunkCount" INTEGER NOT NULL DEFAULT 0,
        "lastModified" TEXT NOT NULL, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
      );
      CREATE UNIQUE INDEX "idx_doc_mount_file_links_mp_path" ON "doc_mount_file_links" ("mountPointId", "relativePath");
      CREATE TABLE "doc_mount_blobs_new" ("id" TEXT PRIMARY KEY);
    `);
    const addLink = db.prepare(
      `INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, lastModified, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    addLink.run('l-doc', 'f-doc', MP, 'notes/a.md', 'a.md', TS, TS, TS);
    addLink.run('l-pdf', 'f-pdf', MP, 'papers/report.pdf', 'report.pdf', TS, TS, TS);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const links = db.prepare('SELECT id, description FROM doc_mount_file_links ORDER BY id').all();
    expect(links).toEqual([
      { id: 'l-doc', description: '' },
      { id: 'l-pdf', description: 'Kept caption.' },
    ]);
    expect(db.prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').get('c1').linkId).toBe('l-doc');
    expect(columns('doc_mount_files')).not.toContain('mountPointId');
    expect(tables()).not.toContain('doc_mount_blobs_new');
  });
});

describe('assignContentRowsToFiles', () => {
  const file = (id: string, relativePath: string) => ({ id, mountPointId: MP, relativePath });
  const row = (id: string, relativePath: string) => ({ id, mountPointId: MP, relativePath });

  it('pairs by exact path before it considers case', () => {
    const { owners, unmatched } = assignContentRowsToFiles(
      [file('f1', 'a.md'), file('f2', 'A.md')],
      [row('r2', 'A.md'), row('r1', 'a.md')],
    );
    expect(Object.fromEntries(owners)).toEqual({ r1: 'f1', r2: 'f2' });
    expect(unmatched).toEqual([]);
  });

  it('accepts a single file row whose path differs only by case', () => {
    const { owners, unmatched } = assignContentRowsToFiles([file('f1', 'Notes/A.md')], [row('r1', 'notes/a.md')]);
    expect(Object.fromEntries(owners)).toEqual({ r1: 'f1' });
    expect(unmatched).toEqual([]);
  });

  it('reports a row with no file, and one with two equally loose candidates', () => {
    const { owners, unmatched } = assignContentRowsToFiles(
      [file('f1', 'x.md'), file('f2', 'X.md')],
      [row('r-none', 'gone.md'), row('r-ambiguous', 'X.MD')],
    );
    expect(owners.size).toBe(0);
    expect(unmatched.map((u) => [u.id, u.freeCandidates]).sort()).toEqual([['r-ambiguous', 2], ['r-none', 0]]);
  });
});

describe('add-doc-mount-file-links-v1 label', () => {
  it('names the release that first shipped it (#759)', () => {
    expect(migration.introducedInVersion).toBe('4.4.0');
  });
});
