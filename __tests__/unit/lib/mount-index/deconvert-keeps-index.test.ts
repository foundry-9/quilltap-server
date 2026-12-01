/**
 * @jest-environment node
 *
 * Database → folder conversion, against real SQLite and a real directory.
 *
 * The conversion writes every document and blob out, and only then lets go of
 * the database copy. These tests hold the two halves of that:
 *
 *   - a store that cannot be written out whole is left exactly as it was
 *     (a failed write used to be followed by the deletion of the copy that
 *     had not been written);
 *   - a store that is written out keeps its link rows, so the chunks and
 *     embeddings keyed to them survive and the next scan finds every file
 *     unchanged (the index used to be emptied and never rebuilt).
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomUUID } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// A real directory is always "persistent" here; the container check is not
// what these tests are about.
jest.mock('@/lib/mount-index/persistent-target', () => ({
  assertPersistentTarget: jest.fn(async () => undefined),
}));

jest.mock('@/lib/mount-index/converters', () => ({
  convertToPlainText: jest.fn(async () => 'converted text'),
}));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import {
  adoptDiskAsSource,
  DeconvertIncompleteError,
  writeStoreToDirectory,
} from '@/lib/mount-index/conversion';
import { processMountFile } from '@/lib/mount-index/scanner';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

const MP = randomUUID();
const PDF = Buffer.from('%PDF-1.4 not a real pdf, but bytes all the same');

let db: any;
let links: DocMountFileLinksRepository;
let files: DocMountFilesRepository;
let documents: DocMountDocumentsRepository;
let blobs: DocMountBlobsRepository;
let chunks: DocMountChunksRepository;
let workDir: string;
let target: string;

function store(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  return {
    id: MP,
    name: 'Lore',
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    ...overrides,
  } as DocMountPoint;
}

async function writeDoc(relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId: MP,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
}

async function writeBlob(relativePath: string, data: Buffer) {
  const { link } = await links.linkBlobContent({
    mountPointId: MP,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'pdf',
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/pdf',
    storedMimeType: 'application/pdf',
    sha256: sha(data),
    data,
    normalizeImages: false,
  });
  return link;
}

function addChunk(linkId: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO doc_mount_chunks (id, linkId, mountPointId, chunkIndex, content, tokenCount, embedding, createdAt, updatedAt)
     VALUES (?, ?, ?, 0, 'chunk text', 2, ?, ?, ?)`
  ).run(id, linkId, MP, Buffer.from([1, 2, 3, 4]), now, now);
  return id;
}

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...params) as { c: number }).c;

const linkRow = (id: string) =>
  db.prepare(
    `SELECT l.id, l.fileId, l.relativePath, f.source FROM doc_mount_file_links l
     JOIN doc_mount_files f ON f.id = l.fileId WHERE l.id = ?`
  ).get(id) as { id: string; fileId: string; relativePath: string; source: string } | undefined;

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
  blobs = new DocMountBlobsRepository();
  chunks = new DocMountChunksRepository();
  // First access mints each table.
  await files.findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountFiles: files,
    docMountDocuments: documents,
    docMountBlobs: blobs,
    docMountChunks: chunks,
  } as never);

  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-deconvert-'));
  target = path.join(workDir, 'out');
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(workDir, { recursive: true, force: true });
});

describe('writeStoreToDirectory', () => {
  it('writes every document and blob, and changes nothing in the database', async () => {
    await writeDoc('notes/a.md', '# A');
    await writeDoc('b.md', '# B');
    await writeBlob('scans/report.pdf', PDF);

    const result = await writeStoreToDirectory(store(), target);

    expect(result).toMatchObject({ filesWritten: 2, blobsWritten: 1, errors: [] });
    expect(await fs.readFile(path.join(target, 'notes/a.md'), 'utf-8')).toBe('# A');
    expect(await fs.readFile(path.join(target, 'b.md'), 'utf-8')).toBe('# B');
    expect((await fs.readFile(path.join(target, 'scans/report.pdf'))).equals(PDF)).toBe(true);
    expect(count('doc_mount_file_links')).toBe(3);
    expect(count('doc_mount_documents')).toBe(2);
    expect(count('doc_mount_blobs')).toBe(1);
  });

  it('refuses, with the store untouched, when one file cannot be written', async () => {
    // A store may hold a file `clash` and a file `clash/inner.md`; a disk cannot.
    const kept = await writeDoc('clash', 'the file');
    const inner = await writeDoc('clash/inner.md', 'the file inside');
    addChunk(inner.id);

    const failure = await writeStoreToDirectory(store(), target).catch(e => e);

    expect(failure).toBeInstanceOf(DeconvertIncompleteError);
    expect((failure as DeconvertIncompleteError).result.errors.map(e => e.relativePath)).toContain('clash/inner.md');
    expect(String((failure as Error).message)).toContain('Nothing in the store was changed');
    // Both documents are still in the database, with their links and chunks.
    expect(count('doc_mount_file_links')).toBe(2);
    expect(count('doc_mount_documents')).toBe(2);
    expect(count('doc_mount_chunks')).toBe(1);
    expect(linkRow(kept.id)?.source).toBe('database');
  });

  it('refuses a stored path that would land outside the target directory', async () => {
    // An imported bundle can supply index rows; one of them names a path
    // that climbs out of the store.
    const escaped = await writeDoc('safe.md', 'escapes');
    db.prepare('UPDATE doc_mount_file_links SET relativePath = ? WHERE id = ?').run('../outside.md', escaped.id);

    const failure = await writeStoreToDirectory(store(), target).catch(e => e);

    expect(failure).toBeInstanceOf(DeconvertIncompleteError);
    await expect(fs.access(path.join(workDir, 'outside.md'))).rejects.toThrow();
    expect(count('doc_mount_documents')).toBe(1);
  });

  it('refuses when the store lists a file whose content could not be read', async () => {
    await writeDoc('whole.md', 'present');
    const hollow = await writeDoc('hollow.md', 'about to lose its payload');
    db.prepare('DELETE FROM doc_mount_documents WHERE fileId = ?').run(hollow.fileId);

    const failure = await writeStoreToDirectory(store(), target).catch(e => e);

    expect(failure).toBeInstanceOf(DeconvertIncompleteError);
    expect((failure as DeconvertIncompleteError).result.errors).toEqual([
      { relativePath: 'hollow.md', error: 'has no content in the database to write' },
    ]);
  });

  it('refuses when two documents are one file to the disk', async () => {
    // `Café.md` and `CAFÉ.md` are two rows to the store (its paths fold ASCII
    // only). On a case-insensitive volume they are one file, and the second
    // write would replace the first.
    await writeDoc('Café.md', 'the first');
    await writeDoc('CAFÉ.md', 'the second');
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(path.join(workDir, 'probe-é'), '');
    const diskFoldsCase = await fs.access(path.join(workDir, 'PROBE-É')).then(() => true, () => false);

    const outcome = await writeStoreToDirectory(store(), target).catch(e => e);

    if (diskFoldsCase) {
      expect(outcome).toBeInstanceOf(DeconvertIncompleteError);
      expect(count('doc_mount_documents')).toBe(2);
    } else {
      expect(outcome).toMatchObject({ filesWritten: 2, errors: [] });
    }
  });
});

describe('adoptDiskAsSource', () => {
  it('keeps each link row and its chunks, and collects the database payload it leaves', async () => {
    const doc = await writeDoc('notes/a.md', '# A');
    const pdf = await writeBlob('scans/report.pdf', PDF);
    const chunkId = addChunk(doc.id);
    await writeStoreToDirectory(store(), target);
    const onDisk = store({ mountType: 'filesystem', basePath: target });

    const adopted = await adoptDiskAsSource(onDisk);

    expect(adopted).toEqual({ linksAdopted: 2, linksLeft: 0 });
    // Same link rows, now reading from disk.
    expect(linkRow(doc.id)).toMatchObject({ relativePath: 'notes/a.md', source: 'filesystem' });
    expect(linkRow(pdf.id)).toMatchObject({ relativePath: 'scans/report.pdf', source: 'filesystem' });
    expect(count('doc_mount_file_links')).toBe(2);
    // The chunk (and its embedding) is still there, under the same link.
    expect(db.prepare('SELECT linkId FROM doc_mount_chunks WHERE id = ?').get(chunkId)).toEqual({ linkId: doc.id });

    // The database copies went as their last link left them (#398), so the
    // sweep has nothing left to collect.
    expect(count('doc_mount_documents')).toBe(0);
    expect(count('doc_mount_blobs')).toBe(0);
    expect(await links.sweepOrphanedFiles()).toBe(0);
    expect(count('doc_mount_chunks')).toBe(1);
  });

  it('leaves the next scan nothing to do: every adopted file reads as unchanged', async () => {
    const doc = await writeDoc('notes/a.md', '# A');
    addChunk(doc.id);
    await writeStoreToDirectory(store(), target);
    const onDisk = store({ mountType: 'filesystem', basePath: target });
    await adoptDiskAsSource(onDisk);

    const outcome = await processMountFile(onDisk, path.join(target, 'notes/a.md'), 'notes/a.md');

    expect(outcome).toEqual({ status: 'unchanged' });
    expect(count('doc_mount_chunks')).toBe(1);
  });

  it('leaves a link alone when its file is not on disk', async () => {
    const doc = await writeDoc('gone.md', 'never written');
    await fs.mkdir(target, { recursive: true });

    const adopted = await adoptDiskAsSource(store({ mountType: 'filesystem', basePath: target }));

    expect(adopted).toEqual({ linksAdopted: 0, linksLeft: 1 });
    expect(linkRow(doc.id)?.source).toBe('database');
    expect(count('doc_mount_documents')).toBe(1);
  });
});
