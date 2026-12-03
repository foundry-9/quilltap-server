/**
 * @jest-environment node
 *
 * A content row (`doc_mount_files`) is the bytes, where they are kept and
 * their kind — nothing a location decides (#398).
 *
 * Every store holding the same bytes used to share one content row, and the
 * row's `source` and `fileType` were written to suit whichever location
 * touched it last: a filesystem → database conversion flipped a shared row to
 * `database`, a rename rewrote a shared row's `fileType`, and restore refused
 * a second filesystem link to one row, so two identical files in a folder
 * store came back as one.
 *
 * Covers:
 *   - two identical files in a folder store restore (link `create`) both;
 *   - the same PDF in a folder store and a database store: two content rows,
 *     the database copy reads `source: 'database'` and offers a caption;
 *   - a database store's link on an older shared filesystem row still reads
 *     as database-sourced;
 *   - a rename reports its own type and leaves the other copy's alone;
 *   - a conversion's re-point keeps the link's chunks and collects the
 *     filesystem row it left;
 *   - a filesystem link the scanner re-points collects the row it left.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { moveDatabaseDocument } from '@/lib/mount-index/database-store';
import { hasDescription } from '@/lib/folder-browser/document-actions';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));

// ── Load the real native SQLite driver (not the jest mock alias) ──────────────
function loadDriver() {
  const repoRoot = process.cwd();
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('doc-mount-content-identity.test: no real SQLite binding available');
}
const Database = loadDriver();

const shaOf = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

const FOLDER_STORE = randomUUID();
const DB_STORE = randomUUID();
const OTHER_DB_STORE = randomUUID();
const NOW = '2026-11-30T12:00:00.000Z';
const PDF = Buffer.from('%PDF-1.4 the harbour survey, one page');

let db: any;
let links: DocMountFileLinksRepository;
let files: DocMountFilesRepository;
let documents: DocMountDocumentsRepository;
let chunks: DocMountChunksRepository;

const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
const fileRow = (id: string) =>
  db.prepare('SELECT id, sha256, fileType, source FROM doc_mount_files WHERE id = ?').get(id) as
    | { id: string; sha256: string; fileType: string; source: string }
    | undefined;

async function onDisk(mountPointId: string, relativePath: string, text: string, fileType: 'markdown' | 'pdf' = 'markdown') {
  return links.linkFilesystemFile({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    fileType,
    sha256: shaOf(text),
    fileSizeBytes: Buffer.byteLength(text),
    lastModified: NOW,
  });
}

async function inDatabase(mountPointId: string, relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: shaOf(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
}

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  files = new DocMountFilesRepository();
  documents = new DocMountDocumentsRepository();
  chunks = new DocMountChunksRepository();
  const folders = new DocMountFoldersRepository();
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  // The projection asks which stores are database-backed.
  db.exec('CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT, mountType TEXT)');
  db.prepare('INSERT INTO doc_mount_points (id, name, mountType) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)')
    .run(FOLDER_STORE, 'Folder', 'filesystem', DB_STORE, 'Lore', 'database', OTHER_DB_STORE, 'Annex', 'database');

  jest.mocked(getRepositories).mockReturnValue({
    // The writers' guard reads the store before every change (#424).
    docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' })) },
    docMountFileLinks: links,
    docMountFiles: files,
    docMountDocuments: documents,
    docMountChunks: chunks,
    docMountFolders: folders,
  } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('two identical files in a folder-backed store', () => {
  it('share a content row, and both come back from a restore', async () => {
    const a = await onDisk(FOLDER_STORE, 'a.md', '# Same words');
    const b = await onDisk(FOLDER_STORE, 'b.md', '# Same words');
    expect(a.fileId).toBe(b.fileId);

    // What a backup holds, and restore step 22d's replay of it.
    const archivedFile = db.prepare('SELECT * FROM doc_mount_files WHERE id = ?').get(a.fileId);
    const archivedLinks = db.prepare('SELECT * FROM doc_mount_file_links ORDER BY relativePath').all();
    db.exec('DELETE FROM doc_mount_file_links; DELETE FROM doc_mount_files;');

    const { id: fileId, createdAt: _fc, updatedAt: _fu, ...fileData } = archivedFile;
    await files.create(fileData, { id: fileId });
    for (const link of archivedLinks) {
      const { id, createdAt: _c, updatedAt: _u, ...linkData } = link;
      await links.create({
        ...linkData,
        // SQLite keeps the policy flags as 0/1; the backup carries booleans.
        allowEmbed: !!linkData.allowEmbed,
        allowCharacterRead: !!linkData.allowCharacterRead,
        allowCharacterWrite: !!linkData.allowCharacterWrite,
      }, { id });
    }

    const restored = await links.findByMountPointId(FOLDER_STORE);
    expect(restored.map(l => l.relativePath).sort()).toEqual(['a.md', 'b.md']);
    expect(new Set(restored.map(l => l.fileId))).toEqual(new Set([fileId]));
  });
});

describe('the same PDF in a folder-backed store and a database-backed one', () => {
  it('lands on two content rows, and the database copy is a database file with a caption', async () => {
    const folderCopy = await onDisk(FOLDER_STORE, 'survey.pdf', PDF.toString('latin1'), 'pdf');
    db.prepare('UPDATE doc_mount_files SET sha256 = ? WHERE id = ?').run(shaOf(PDF), folderCopy.fileId);
    const dbCopy = await links.linkBlobContent({
      mountPointId: DB_STORE,
      relativePath: 'survey.pdf',
      fileName: 'survey.pdf',
      folderId: null,
      fileType: 'pdf',
      originalFileName: 'survey.pdf',
      originalMimeType: 'application/pdf',
      storedMimeType: 'application/pdf',
      sha256: shaOf(PDF),
      data: PDF,
    });

    expect(dbCopy.file.id).not.toBe(folderCopy.fileId);
    expect(fileRow(folderCopy.fileId)).toMatchObject({ source: 'filesystem', fileType: 'pdf' });
    expect(fileRow(dbCopy.file.id)).toMatchObject({ source: 'database', fileType: 'pdf' });

    const inDb = await links.findByMountPointAndPath(DB_STORE, 'survey.pdf');
    const inFolder = await links.findByMountPointAndPath(FOLDER_STORE, 'survey.pdf');
    expect(inDb).toMatchObject({ source: 'database', fileType: 'pdf' });
    expect(inFolder).toMatchObject({ source: 'filesystem', fileType: 'pdf' });
    expect(hasDescription({ ...inDb!, kind: 'file' } as never)).toBe(true);
    expect(hasDescription({ ...inFolder!, kind: 'file' } as never)).toBe(false);
  });

  it('a database store link on an older shared filesystem row still reads as database-sourced', async () => {
    // What a conversion before 4.16 could leave: a database store's link on
    // the content row a folder store's file still reads from disk.
    const folderCopy = await onDisk(FOLDER_STORE, 'survey.pdf', 'the survey', 'pdf');
    const now = NOW;
    db.prepare(`INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, description,
      conversionStatus, extractionStatus, chunkCount, allowEmbed, allowCharacterRead, allowCharacterWrite,
      lastModified, createdAt, updatedAt)
      VALUES (?, ?, ?, 'survey.pdf', 'survey.pdf', '', 'pending', 'none', 0, 1, 1, 1, ?, ?, ?)`)
      .run(randomUUID(), folderCopy.fileId, DB_STORE, now, now, now);

    expect(await links.findByMountPointAndPath(DB_STORE, 'survey.pdf')).toMatchObject({ source: 'database' });
    expect(await links.findByMountPointAndPath(FOLDER_STORE, 'survey.pdf')).toMatchObject({ source: 'filesystem' });
    const listed = await files.findByMountPointId(DB_STORE);
    expect(listed.map(l => l.source)).toEqual(['database']);
  });
});

describe('a rename in a database-backed store', () => {
  it('reports the type its new name says and leaves the other copy of the bytes alone', async () => {
    const original = await inDatabase(DB_STORE, 'notes.md', '# Shared words');
    const copy = await inDatabase(OTHER_DB_STORE, 'notes.md', '# Shared words');
    expect(copy.fileId).toBe(original.fileId);

    await moveDatabaseDocument(DB_STORE, 'notes.md', 'notes.txt');

    expect(await links.findByMountPointAndPath(DB_STORE, 'notes.txt')).toMatchObject({ fileType: 'txt' });
    expect(await links.findByMountPointAndPath(OTHER_DB_STORE, 'notes.md')).toMatchObject({ fileType: 'markdown' });
    expect(await documents.findByMountPointAndPath(DB_STORE, 'notes.txt')).toMatchObject({ fileType: 'txt' });
    // The shared row itself was not rewritten.
    expect(fileRow(original.fileId)).toMatchObject({ fileType: 'markdown' });
  });

  it('refuses a name the document cannot keep', async () => {
    await inDatabase(DB_STORE, 'x.md', '# Words');

    await expect(moveDatabaseDocument(DB_STORE, 'x.md', 'x.png')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(await links.findByMountPointAndPath(DB_STORE, 'x.md')).not.toBeNull();
  });
});

describe('a file moving from disk into the database', () => {
  it('keeps its link\'s chunks and collects the filesystem row it left', async () => {
    const text = '# Harbour\nThe lamplighter keeps a ledger.';
    const scanned = await onDisk(DB_STORE, 'harbour.md', text);
    const [chunk] = await chunks.bulkInsert([{
      linkId: scanned.id,
      mountPointId: DB_STORE,
      chunkIndex: 0,
      content: 'the lamplighter keeps a ledger',
      tokenCount: 6,
      headingContext: null,
      embedding: new Float32Array([0.6, 0.8]),
    }]);

    // The conversion's write for this file.
    const converted = await inDatabase(DB_STORE, 'harbour.md', text);

    expect(converted.id).toBe(scanned.id);
    expect(converted.fileId).not.toBe(scanned.fileId);
    expect(fileRow(converted.fileId)).toMatchObject({ source: 'database' });
    expect(fileRow(scanned.fileId)).toBeUndefined();
    expect(db.prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').get(chunk.id)).toEqual({ linkId: scanned.id });
  });
});

describe('a file on disk whose bytes changed', () => {
  it('re-points its link and collects the row it left', async () => {
    const first = await onDisk(FOLDER_STORE, 'log.md', 'first words');
    const second = await onDisk(FOLDER_STORE, 'log.md', 'second words');

    expect(second.id).toBe(first.id);
    expect(second.fileId).not.toBe(first.fileId);
    expect(fileRow(first.fileId)).toBeUndefined();
    expect(count('doc_mount_files')).toBe(1);
  });
});
