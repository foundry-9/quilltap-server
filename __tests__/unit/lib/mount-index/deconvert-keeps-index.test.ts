/**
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
 *     unchanged (the index used to be emptied and never rebuilt);
 *   - a picture among them, which a folder store does not index, keeps an
 *     entry that follows its bytes, so its thumbnail is of the picture that
 *     is there now (#1032).
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomUUID } from 'crypto';
import sharp from 'sharp';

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

// The thumbnail cache, in memory.
const mockThumbnails = new Map<string, Buffer>();
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    readRaw: jest.fn(async (key: string) => mockThumbnails.get(key) ?? null),
    uploadRaw: jest.fn(async ({ storageKey, content }: { storageKey: string; content: Buffer }) => {
      mockThumbnails.set(storageKey, content);
    }),
  },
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
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { handleGetThumbnail } from '@/server/routes/v1/files/[id]/actions/thumbnail';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

const MP = randomUUID();
const PDF = Buffer.from('%PDF-1.4 not a real pdf, but bytes all the same');

let db: any;
let links: DocMountFileLinksRepository;
let files: DocMountFilesRepository;
let documents: DocMountDocumentsRepository;
let blobs: DocMountBlobsRepository;
let folders: DocMountFoldersRepository;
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
  db.prepare('UPDATE doc_mount_file_links SET chunkCount = chunkCount + 1 WHERE id = ?').run(linkId);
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
  folders = new DocMountFoldersRepository();
  await folders.findByMountPointId('seed');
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
    docMountFolders: folders,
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

describe('folders in a store moved out to a folder (L182)', () => {
  async function addFolder(folderPath: string, parentId: string | null = null) {
    return folders.create({ mountPointId: MP, parentId, name: path.posix.basename(folderPath), path: folderPath });
  }
  const isDirectory = (folderPath: string) =>
    fs.stat(path.join(target, folderPath)).then(stat => stat.isDirectory(), () => false);

  it('makes the empty ones on disk too, counts them, and their rows outlive the scan', async () => {
    await writeDoc('b.md', '# B');
    const drafts = await addFolder('Drafts');
    const old = await addFolder('Drafts/Old', drafts.id);

    const result = await writeStoreToDirectory(store(), target);
    const onDisk = store({ mountType: 'filesystem', basePath: target });
    jest.mocked(getRepositories).mockReturnValue({
      ...getRepositories(),
      docMountPoints: {
        findById: jest.fn(async () => onDisk),
        updateScanStatus: jest.fn(async () => undefined),
        updateLastScanned: jest.fn(async () => undefined),
      },
    } as never);
    await adoptDiskAsSource(onDisk);
    await scanMountPoint(onDisk);

    expect((await folders.findByMountPointId(MP)).map(row => row.id).sort()).toEqual([drafts.id, old.id].sort());
    expect(await isDirectory('Drafts/Old')).toBe(true);
    expect(result).toMatchObject({ filesWritten: 1, foldersWritten: 2, errors: [] });
  });

  it('writes a store that holds nothing but folders', async () => {
    await addFolder('Drafts');

    expect(await writeStoreToDirectory(store(), target)).toMatchObject({ filesWritten: 0, foldersWritten: 1, errors: [] });
    expect(await isDirectory('Drafts')).toBe(true);
  });

  it('refuses when the folders could not be read, rather than leave them out', async () => {
    await writeDoc('b.md', '# B');
    await addFolder('Drafts');
    // The ordinary finder answers empty when it fails.
    jest.spyOn(folders, 'findByMountPointId').mockResolvedValue([]);

    const failure = await writeStoreToDirectory(store(), target).catch(e => e);

    expect(failure).toBeInstanceOf(DeconvertIncompleteError);
    expect(String(failure.message)).toContain('1 folders but only 0');
  });

  it('refuses a folder that would land outside the target, or that a file stands in the way of', async () => {
    await writeDoc('clash', 'a file of that name');
    await addFolder('clash');
    await addFolder('../outside');

    const failure = await writeStoreToDirectory(store(), target).catch(e => e);

    expect(failure).toBeInstanceOf(DeconvertIncompleteError);
    expect((failure as DeconvertIncompleteError).result.errors.map(e => e.relativePath).sort()).toEqual(['../outside', 'clash']);
    await expect(fs.access(path.join(workDir, 'outside'))).rejects.toThrow();
    expect(count('doc_mount_documents')).toBe(1);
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

    expect(adopted).toEqual({ linksAdopted: 2, linksLeft: 0, linksKeptInDatabase: 0 });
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

    expect(adopted).toEqual({ linksAdopted: 0, linksLeft: 1, linksKeptInDatabase: 0 });
    expect(linkRow(doc.id)?.source).toBe('database');
    expect(count('doc_mount_documents')).toBe(1);
  });
});

describe('a picture in a store moved out to a folder (#1032)', () => {
  const PICTURE = 'images/lighthouse.webp';
  let onDisk: DocMountPoint;
  let red: Buffer;
  let blue: Buffer;

  const flat = (r: number, g: number, b: number) =>
    sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g, b } } }).webp().toBuffer();
  const abs = () => path.join(target, PICTURE);
  const row = () => links.findByMountPointAndPath(MP, PICTURE);

  /** Which picture the thumbnail route shows for a link id, and its `ETag`. */
  async function thumbnail(id: string, ifNoneMatch?: string) {
    const request = {
      url: `http://localhost:3000/api/v1/files/${id}?action=thumbnail&size=100`,
      headers: new Headers(ifNoneMatch ? { 'if-none-match': ifNoneMatch } : {}),
    } as unknown as Request;
    const response = (await handleGetThumbnail(request, { repos: getRepositories() } as never, id)) as Response;
    if (response.status !== 200) return { status: response.status };
    const { data } = await sharp(Buffer.from(await response.arrayBuffer())).removeAlpha().raw()
      .toBuffer({ resolveWithObject: true });
    return { status: 200, shows: data[0] > data[2] ? 'red' : 'blue', etag: response.headers.get('etag')! };
  }

  beforeEach(async () => {
    mockThumbnails.clear();
    red = await flat(220, 20, 20);
    blue = await flat(20, 20, 220);
    onDisk = store({ mountType: 'filesystem', basePath: target });
    jest.mocked(getRepositories).mockReturnValue({
      ...getRepositories(),
      docMountPoints: {
        findById: jest.fn(async () => onDisk),
        updateScanStatus: jest.fn(async () => undefined),
        updateLastScanned: jest.fn(async () => undefined),
      },
    } as never);
  });

  /** The picture, captioned and closed to characters, in a store just deconverted. */
  async function deconvertedPicture() {
    const { link } = await links.linkBlobContent({
      mountPointId: MP,
      relativePath: PICTURE,
      fileName: 'lighthouse.webp',
      folderId: null,
      fileType: 'blob',
      originalFileName: 'lighthouse.webp',
      originalMimeType: 'image/webp',
      storedMimeType: 'image/webp',
      sha256: sha(red),
      data: red,
      description: 'The lighthouse at dusk',
      normalizeImages: false,
    });
    db.prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 0 WHERE id = ?').run(link.id);
    await writeStoreToDirectory(store(), target);
    await adoptDiskAsSource(onDisk);
    return link;
  }

  it('follows the file on disk: same link, new hash, new thumbnail', async () => {
    const link = await deconvertedPicture();
    const before = await thumbnail(link.id);
    expect(before).toMatchObject({ status: 200, shows: 'red' });
    const oldContentId = (await row())!.fileId;

    await fs.writeFile(abs(), blue);
    const outcome = await processMountFile(onDisk, abs(), PICTURE);

    expect(outcome).toEqual({ status: 'modified', chunksCreated: 0 });
    expect(await row()).toMatchObject({
      id: link.id,
      sha256: sha(blue),
      fileSizeBytes: blue.length,
      fileType: 'blob',
      source: 'filesystem',
      description: 'The lighthouse at dusk',
      conversionStatus: link.conversionStatus,
      allowCharacterRead: false,
      allowCharacterWrite: true,
    });
    expect(count('doc_mount_chunks')).toBe(0);
    expect(count('doc_mount_files WHERE id = ?', oldContentId)).toBe(0);
    // A browser holding the old picture is sent the new one, not a 304.
    const after = await thumbnail(link.id, before.etag);
    expect(after).toMatchObject({ status: 200, shows: 'blue' });
    expect(await thumbnail(link.id, after.etag)).toEqual({ status: 304 });

    expect(await processMountFile(onDisk, abs(), PICTURE)).toEqual({ status: 'unchanged' });
  });

  it('is brought up to date by a scan, which leaves a picture with no entry out', async () => {
    const link = await deconvertedPicture();
    await fs.writeFile(abs(), blue);
    await fs.writeFile(path.join(target, 'images/stranger.webp'), red);

    const result = await scanMountPoint(onDisk);

    expect(result).toMatchObject({ filesNew: 0, filesModified: 1, filesDeleted: 0, errors: [] });
    expect(await row()).toMatchObject({ id: link.id, sha256: sha(blue) });
    expect(await links.findByMountPointAndPath(MP, 'images/stranger.webp')).toBeNull();
  });

  it('loses the mark of a failed read once it can be read again', async () => {
    const link = await deconvertedPicture();
    await links.update(link.id, { conversionStatus: 'failed', conversionError: 'could not be read' });

    expect(await processMountFile(onDisk, abs(), PICTURE)).toEqual({ status: 'unchanged' });

    expect(await row()).toMatchObject({ conversionStatus: 'skipped', conversionError: null, sha256: sha(red) });
  });

  it('keeps its entry and caption through the scan when the store\'s patterns do not admit it (#1157)', async () => {
    onDisk = store({ mountType: 'filesystem', basePath: target, includePatterns: ['*.md', '*.pdf'] });
    const { link } = await links.linkBlobContent({
      mountPointId: MP, relativePath: PICTURE, fileName: 'lighthouse.webp', folderId: null, fileType: 'blob',
      originalFileName: 'lighthouse.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
      sha256: sha(red), data: red, description: 'The lighthouse at dusk', normalizeImages: false,
    });
    const doc = await writeDoc('notes/a.md', '# A');
    const pdf = await writeBlob('scans/report.pdf', PDF);
    addChunk(doc.id);
    const left = await writeDoc('notes/list.txt', 'left out');
    await writeStoreToDirectory(store(), target);

    const adopted = await adoptDiskAsSource(onDisk);

    // The text file the patterns leave out is re-pointed, for the scan to drop.
    expect(adopted).toEqual({ linksAdopted: 3, linksLeft: 0, linksKeptInDatabase: 1 });
    expect(linkRow(link.id)?.source).toBe('database');
    expect(linkRow(doc.id)?.source).toBe('filesystem');
    expect(linkRow(pdf.id)?.source).toBe('filesystem');

    const result = await scanMountPoint(onDisk);

    expect(result).toMatchObject({ filesDeleted: 1, errors: [] });
    expect(await row()).toMatchObject({ id: link.id, source: 'database', sha256: sha(red), description: 'The lighthouse at dusk' });
    expect(linkRow(left.id)).toBeUndefined();
    expect(await links.sweepOrphanedFiles()).toBe(0);
    expect(count('doc_mount_blobs')).toBe(1);
    // The copy on disk is there too.
    expect(sha(await fs.readFile(abs()))).toBe(sha(red));
  });

  it('leaves an entry whose bytes the database holds alone', async () => {
    const { link } = await links.linkBlobContent({
      mountPointId: MP, relativePath: PICTURE, fileName: 'lighthouse.webp', folderId: null, fileType: 'blob',
      originalFileName: 'lighthouse.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
      sha256: sha(red), data: red, normalizeImages: false,
    });
    await fs.mkdir(path.dirname(abs()), { recursive: true });
    await fs.writeFile(abs(), blue);

    expect(await processMountFile(onDisk, abs(), PICTURE)).toEqual({ status: 'beside-upload' });

    expect(await row()).toMatchObject({ id: link.id, source: 'database', sha256: sha(red) });
    expect(count('doc_mount_blobs')).toBe(1);
  });
});
