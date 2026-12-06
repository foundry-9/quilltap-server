/**
 * @jest-environment node
 *
 * Folder → database conversion (`convertMountPointToDatabase`), against real
 * SQLite and a real directory.
 *
 * A folder store can hold files whose bytes were never on disk: a blob
 * written with `assetStorage: 'database'` (a Console attachment, a
 * `writeStoreBlob` bridge). The conversion used to read every link from disk
 * and, on any read failure, delete the link with its content: for those
 * files, the only copy (4.16 bug hunt, D1). These tests hold:
 *
 *   - a database-held file is kept as it is, its bytes untouched;
 *   - only a file the disk says is gone (`ENOENT`) loses its link;
 *   - any other read failure keeps the link and refuses the switch;
 *   - an index that could not be listed refuses the switch;
 *   - a folder that is not there refuses before anything is changed.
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

jest.mock('@/lib/mount-index/persistent-target', () => ({
  assertPersistentTarget: jest.fn(async () => undefined),
}));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { ConvertIncompleteError, convertMountPointToDatabase } from '@/lib/mount-index/conversion';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

const MP = randomUUID();
const ATTACHMENT = Buffer.from('%PDF-1.4 bytes that only the database holds');

let db: any;
let links: DocMountFileLinksRepository;
let files: DocMountFilesRepository;
let workDir: string;

function store(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  return {
    id: MP,
    name: 'Lore',
    basePath: workDir,
    mountType: 'filesystem',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'converting',
    ...overrides,
  } as DocMountPoint;
}

/** A file on disk, indexed the way the scanner indexes it. */
async function diskFile(relativePath: string, content: string) {
  const absolute = path.join(workDir, relativePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, content, 'utf-8');
  return links.linkFilesystemFile({
    mountPointId: MP,
    relativePath,
    fileName: path.posix.basename(relativePath),
    fileType: 'markdown',
    sha256: sha(content),
    fileSizeBytes: Buffer.byteLength(content),
    lastModified: new Date().toISOString(),
  });
}

/** A blob the folder store keeps in the database (`assetStorage: 'database'`). */
async function databaseHeldBlob(relativePath: string, data: Buffer) {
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

const linkSource = (id: string) =>
  (db.prepare(
    `SELECT f.source FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId WHERE l.id = ?`
  ).get(id) as { source: string } | undefined)?.source;

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...params) as { c: number }).c;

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
  const documents = new DocMountDocumentsRepository();
  const blobs = new DocMountBlobsRepository();
  const chunks = new DocMountChunksRepository();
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

  workDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-convert-')));
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(workDir, { recursive: true, force: true });
});

describe('convertMountPointToDatabase', () => {
  it('keeps a file the folder store already holds in the database, and moves the rest in', async () => {
    const onDisk = await diskFile('notes/a.md', '# A');
    const held = await databaseHeldBlob('attachments/scan.pdf', ATTACHMENT);

    const result = await convertMountPointToDatabase(store());

    expect(result).toMatchObject({
      filesMigrated: 2,
      filesAlreadyInDatabase: 1,
      documentsWritten: 1,
      filesSkipped: 0,
      errors: [],
    });
    // The database-held blob is the same link with the same bytes.
    expect(linkSource(held.id)).toBe('database');
    expect(count('doc_mount_blobs')).toBe(1);
    expect(count('doc_mount_file_links WHERE id = ?', held.id)).toBe(1);
    // The disk file's link now reads from the database.
    expect(linkSource(onDisk.id)).toBe('database');
  });

  it('drops only a disk file the disk says is gone', async () => {
    const gone = await diskFile('gone.md', 'was here');
    await fs.rm(path.join(workDir, 'gone.md'));
    const kept = await diskFile('kept.md', 'still here');

    const result = await convertMountPointToDatabase(store());

    expect(result).toMatchObject({ filesMigrated: 1, filesSkipped: 1, errors: [] });
    expect(count('doc_mount_file_links WHERE id = ?', gone.id)).toBe(0);
    expect(linkSource(kept.id)).toBe('database');
  });

  it('keeps the link and refuses when a file cannot be read for any other reason', async () => {
    const unreadable = await diskFile('odd.md', 'about to become a directory');
    // A read of a directory fails with EISDIR, not ENOENT: something is there.
    await fs.rm(path.join(workDir, 'odd.md'));
    await fs.mkdir(path.join(workDir, 'odd.md'));

    const failure = await convertMountPointToDatabase(store()).catch(e => e);

    expect(failure).toBeInstanceOf(ConvertIncompleteError);
    expect((failure as ConvertIncompleteError).result.errors).toEqual([
      { relativePath: 'odd.md', error: expect.stringMatching(/^could not be read: /) },
    ]);
    expect(count('doc_mount_file_links WHERE id = ?', unreadable.id)).toBe(1);
    expect(linkSource(unreadable.id)).toBe('filesystem');
  });

  it('refuses when the index list comes back short of what the store holds', async () => {
    await diskFile('a.md', '# A');
    // The list read answers [] on failure; the count does not.
    jest.spyOn(files, 'findByMountPointId').mockResolvedValue([]);

    const failure = await convertMountPointToDatabase(store()).catch(e => e);

    expect(failure).toBeInstanceOf(ConvertIncompleteError);
    expect((failure as ConvertIncompleteError).result.errors[0].error).toContain('lists 1 files');
  });

  it('refuses before anything changes when the store folder is not there', async () => {
    const onDisk = await diskFile('a.md', '# A');
    const held = await databaseHeldBlob('scan.pdf', ATTACHMENT);

    await expect(
      convertMountPointToDatabase(store({ basePath: path.join(workDir, 'unmounted') })),
    ).rejects.toThrow(/unmounted/);

    expect(count('doc_mount_file_links WHERE id IN (?, ?)', onDisk.id, held.id)).toBe(2);
    expect(linkSource(onDisk.id)).toBe('filesystem');
  });
});
