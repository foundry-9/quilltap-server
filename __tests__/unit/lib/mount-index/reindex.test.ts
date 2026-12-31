/**
 * Unit tests for lib/mount-index/reindex.ts
 *
 * `reindexLinks` is not an indexer (#426): it picks the links in scope, hands
 * each to its store's one indexer and counts what came back. So:
 *
 *   - for a database-backed store the doors are mocked (`extractBlobText`,
 *     `reindexDatabaseStoreFile`) and the tests hold the scope filter, the
 *     force semantics and the counting;
 *   - for a folder-backed store the scanner is real, over real SQLite and a
 *     real directory, and the tests hold what a reindex leaves on the link:
 *     its policy flags, checksum, size and chunks.
 *
 * `enqueueEmbeddingJobsScoped` keeps its mocked repositories.
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomUUID } from 'crypto';
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  mock.child = jest.fn(() => mock);
  return { logger: mock };
});

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingGenerate: jest.fn(),
}));

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// The database store's two doors. The folder store's door, the scanner, is real.
jest.mock('@/lib/doc-edit/reindex-file', () => ({
  reindexDatabaseStoreFile: jest.fn(),
}));

jest.mock('@/lib/mount-index/store-file', () => ({
  extractBlobText: jest.fn(),
}));

import { reindexLinks, enqueueEmbeddingJobsScoped } from '@/lib/mount-index/reindex';
import { getRepositories } from '@/lib/repositories/factory';
import { enqueueEmbeddingGenerate } from '@/lib/background-jobs/queue-service';
import { reindexDatabaseStoreFile } from '@/lib/doc-edit/reindex-file';
import { extractBlobText } from '@/lib/mount-index/store-file';
import { processMountFile } from '@/lib/mount-index/scanner';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { DocMountPointSchema, type DocMountPoint } from '@/lib/schemas/mount-index.types';

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockEnqueueEmbeddingGenerate = enqueueEmbeddingGenerate as jest.MockedFunction<typeof enqueueEmbeddingGenerate>;
const mockReindexDatabaseStoreFile = reindexDatabaseStoreFile as jest.MockedFunction<typeof reindexDatabaseStoreFile>;
const mockExtractBlobText = extractBlobText as jest.MockedFunction<typeof extractBlobText>;

function mp(): DocMountPoint {
  return {
    id: 'mp-1',
    name: 'Test mount',
    mountType: 'database',
    basePath: '',
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    conversionStatus: 'idle',
  } as unknown as DocMountPoint;
}

function link(over: Partial<{
  id: string;
  relativePath: string;
  fileType: string;
  source: string;
  extractionStatus: string;
  chunkCount: number;
  fileId: string;
}>) {
  return {
    id: over.id || 'l-1',
    fileId: over.fileId || 'f-1',
    mountPointId: 'mp-1',
    relativePath: over.relativePath || 'doc.pdf',
    fileName: (over.relativePath || 'doc.pdf').split('/').pop() || 'doc.pdf',
    folderId: null,
    description: '',
    descriptionUpdatedAt: null,
    conversionStatus: 'converted',
    conversionError: null,
    plainTextLength: null,
    extractedText: null,
    extractedTextSha256: null,
    extractionStatus: over.extractionStatus || 'pending',
    extractionError: null,
    chunkCount: over.chunkCount ?? 0,
    lastModified: '2026-05-01T00:00:00Z',
    createdAt: '2026-05-01T00:00:00Z',
    updatedAt: '2026-05-01T00:00:00Z',
    source: over.source || 'database',
    fileType: over.fileType || 'pdf',
    sha256: 'abc',
    fileSizeBytes: 100,
  };
}

function chunk(id: string, linkId: string, embedded: boolean) {
  return {
    id,
    linkId,
    mountPointId: 'mp-1',
    fileId: 'f-1',
    chunkIndex: 0,
    content: 'x',
    tokenCount: 1,
    headingContext: null,
    embedding: embedded ? [0.1] : null,
    createdAt: 'now',
    updatedAt: 'now',
  };
}

function makeRepos(over: Partial<{
  links: ReturnType<typeof link>[];
  chunks: ReturnType<typeof chunk>[];
  profiles: { id: string; name: string; isDefault: boolean }[];
  users: { id: string }[];
}> = {}) {
  const links = over.links || [];
  const chunks = over.chunks || [];
  return {
    docMountFileLinks: {
      findByMountPointId: jest.fn().mockResolvedValue(links),
      findEmbeddingFlagsWithUnread: jest.fn().mockResolvedValue({ links: links.map((l) => ({ ...l, allowEmbed: true })), unread: [] }),
      update: jest.fn().mockResolvedValue(null),
    },
    docMountChunks: {
      findByMountPointId: jest.fn().mockResolvedValue(chunks),
      replaceForLink: jest.fn().mockResolvedValue(1),
    },
    docMountBlobs: {
      // Every path holds a blob unless a test says otherwise.
      findByMountPointAndPath: jest.fn(async (_mountPointId: string, relativePath: string) => ({
        id: `blob-${relativePath}`,
        relativePath,
        extractionError: null as string | null,
      })),
      readData: jest.fn().mockResolvedValue(Buffer.from('fake bytes')),
    },
    embeddingProfiles: {
      findAll: jest.fn().mockResolvedValue(over.profiles ?? [{ id: 'p-1', name: 'Default', isDefault: true }]),
    },
    users: {
      findAll: jest.fn().mockResolvedValue(over.users ?? [{ id: 'u-1' }]),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEnqueueEmbeddingGenerate.mockResolvedValue({ jobId: 'job-x', isNew: true });
  mockExtractBlobText.mockResolvedValue(true);
  mockReindexDatabaseStoreFile.mockResolvedValue({ status: 'rechunked', chunks: 1 });
});

/** The paths handed to the database store's indexer, in order. */
const indexedPaths = () => mockReindexDatabaseStoreFile.mock.calls.map(call => call[1]);

// ---------------------------------------------------------------------------
// reindexLinks: a database-backed store
// ---------------------------------------------------------------------------

describe('reindexLinks on a database-backed store', () => {
  it('derives a pending PDF\'s text again and hands the file to the store\'s indexer', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf', extractionStatus: 'pending' })],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result).toMatchObject({ processed: 1, succeeded: 1, failed: 0, skipped: 0 });
    expect(mockExtractBlobText).toHaveBeenCalledWith(
      expect.objectContaining({ blobId: 'blob-a.pdf', linkId: 'l-1', relativePath: 'a.pdf', mountPointId: 'mp-1' }),
    );
    expect(mockReindexDatabaseStoreFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'mp-1' }), 'a.pdf');
    // It writes nothing itself: the chunks and the link are the indexer's.
    expect(repos.docMountChunks.replaceForLink).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
  });

  it('skips already-converted PDFs without --force', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf', extractionStatus: 'converted' })],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result.processed).toBe(0);
    expect(result.skipped).toBe(1);
    expect(mockExtractBlobText).not.toHaveBeenCalled();
    expect(mockReindexDatabaseStoreFile).not.toHaveBeenCalled();
  });

  it('chunks a converted PDF whose text has no chunks, without --force and without deriving the text again', async () => {
    const repos = makeRepos({
      links: [{ ...link({ id: 'l-1', relativePath: 'a.pdf', extractionStatus: 'converted' }), extractedText: 'The tide tables.' as never }],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    expect(await reindexLinks(mp())).toMatchObject({ processed: 1, succeeded: 1, skipped: 0 });
    expect(mockExtractBlobText).not.toHaveBeenCalled();
    expect(indexedPaths()).toEqual(['a.pdf']);
  });

  it('includes already-converted PDFs when --force is set, and derives their text again', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf', extractionStatus: 'converted' })],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { force: true });

    expect(result.processed).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(mockExtractBlobText).toHaveBeenCalledTimes(1);
    expect(indexedPaths()).toEqual(['a.pdf']);
  });

  it('hands a text document with no chunks straight to the indexer: it has no blob to extract', async () => {
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'notes.md', fileType: 'markdown', extractionStatus: 'none', chunkCount: 0 }),
        link({ id: 'l-2', relativePath: 'chunked.md', fileType: 'markdown', extractionStatus: 'none', chunkCount: 3 }),
      ],
    });
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null as never);
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result).toMatchObject({ processed: 1, succeeded: 1, skipped: 1 });
    expect(mockExtractBlobText).not.toHaveBeenCalled();
    expect(indexedPaths()).toEqual(['notes.md']);
  });

  it('asks the store\'s file-type gate, not the type on the link', async () => {
    const repos = makeRepos({
      links: [
        // A picture is not indexed, whatever its link says.
        link({ id: 'l-1', relativePath: 'photo.webp', fileType: 'pdf' }),
        // An uploaded text file kept as a blob is.
        link({ id: 'l-2', relativePath: 'upload.md', fileType: 'blob', extractionStatus: 'none' }),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { force: true });

    expect(result).toMatchObject({ processed: 1, succeeded: 1, skipped: 1 });
    expect(indexedPaths()).toEqual(['upload.md']);
  });

  it('counts a file the indexer leaves alone as skipped', async () => {
    mockReindexDatabaseStoreFile.mockResolvedValueOnce({ status: 'theme-draft' });
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'Themes/mine/theme.json', fileType: 'json', chunkCount: 0 })],
    });
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(null as never);
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result).toMatchObject({ processed: 0, succeeded: 0, failed: 0, skipped: 1 });
  });

  it('narrows to a single file via exact-path scope', async () => {
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' }),
        link({ id: 'l-2', relativePath: 'b.pdf', fileType: 'pdf' }),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { path: 'a.pdf' });

    expect(result.processed).toBe(1);
    expect(indexedPaths()).toEqual(['a.pdf']);
  });

  it('narrows to a folder prefix scope', async () => {
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'Knowledge/a.pdf', fileType: 'pdf' }),
        link({ id: 'l-2', relativePath: 'Knowledge/sub/b.pdf', fileType: 'pdf' }),
        link({ id: 'l-3', relativePath: 'Other/c.pdf', fileType: 'pdf' }),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { path: 'Knowledge' });

    expect(result.processed).toBe(2);
    expect(result.succeeded).toBe(2);
    expect(indexedPaths()).toEqual(['Knowledge/a.pdf', 'Knowledge/sub/b.pdf']);
  });

  it('matches a folder scope the way the store compares paths: case folded, normalised', async () => {
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'lore/notes.pdf', fileType: 'pdf' }),
        link({ id: 'l-2', relativePath: 'Lorebook/index.pdf', fileType: 'pdf' }),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { path: './Lore/' });

    expect(result.processed).toBe(1);
    expect(indexedPaths()).toEqual(['lore/notes.pdf']);
  });

  it('matches a single-file scope in another casing', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'notes/A.pdf', fileType: 'pdf' })],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp(), { path: 'Notes//a.pdf' });

    expect(result.processed).toBe(1);
  });

  it('treats the root as no scope and refuses a traversing one', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' })],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    expect((await reindexLinks(mp(), { path: '/' })).processed).toBe(1);
    await expect(reindexLinks(mp(), { path: '../a.pdf' })).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });

  it('records failures with their messages and continues', async () => {
    mockReindexDatabaseStoreFile.mockRejectedValueOnce(new Error('boom'));
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' }),
        link({ id: 'l-2', relativePath: 'b.pdf', fileType: 'pdf' }),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result.processed).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(result.errors).toEqual([{ relativePath: 'a.pdf', error: 'boom' }]);
  });

  it('counts a PDF with no text as failed, and still has the indexer retire its chunks', async () => {
    mockExtractBlobText.mockResolvedValueOnce(false);
    mockReindexDatabaseStoreFile.mockResolvedValueOnce({ status: 'textless' });
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' })],
    });
    repos.docMountBlobs.findByMountPointAndPath
      .mockResolvedValueOnce({ id: 'blob-1', relativePath: 'a.pdf', extractionError: null })
      .mockResolvedValueOnce({ id: 'blob-1', relativePath: 'a.pdf', extractionError: 'Converter produced no text' });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result).toMatchObject({ processed: 1, failed: 1, succeeded: 0 });
    expect(result.errors).toEqual([{ relativePath: 'a.pdf', error: 'Converter produced no text' }]);
    expect(indexedPaths()).toEqual(['a.pdf']);
  });

  it('counts a file replaced while its text was derived by what the new one is', async () => {
    mockExtractBlobText.mockResolvedValueOnce(false);
    mockReindexDatabaseStoreFile.mockResolvedValueOnce({ status: 'rechunked' } as never);
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' })],
    });
    repos.docMountBlobs.findByMountPointAndPath
      .mockResolvedValueOnce({ id: 'blob-1', relativePath: 'a.pdf', extractionError: null })
      .mockResolvedValueOnce({ id: 'blob-2', relativePath: 'a.pdf', extractionError: null });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    expect(await reindexLinks(mp())).toMatchObject({ processed: 1, failed: 0, succeeded: 1 });
  });

  it('counts a blob whose bytes are missing as failed', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1', relativePath: 'a.pdf', fileType: 'pdf' })],
    });
    repos.docMountBlobs.readData.mockResolvedValue(null);
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await reindexLinks(mp());

    expect(result).toMatchObject({ processed: 1, failed: 1 });
    expect(mockExtractBlobText).not.toHaveBeenCalled();
    expect(mockReindexDatabaseStoreFile).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// reindexLinks: a folder-backed store, against real SQLite and a real directory
// ---------------------------------------------------------------------------

describe('reindexLinks on a folder-backed store', () => {
  const MP = randomUUID();

  let db: any;
  let root: string;
  let store: DocMountPoint;

  function folderStore(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
    return {
      id: MP,
      name: 'Notes',
      basePath: root,
      mountType: 'filesystem',
      storeType: 'documents',
      includePatterns: DocMountPointSchema.shape.includePatterns.parse(undefined),
      excludePatterns: DocMountPointSchema.shape.excludePatterns.parse(undefined),
      enabled: true,
      scanStatus: 'idle',
      conversionStatus: 'idle',
      ...overrides,
    } as DocMountPoint;
  }

  async function put(relativePath: string, content: string): Promise<string> {
    const abs = path.join(root, relativePath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content);
    return abs;
  }

  /** Put a file in the folder and index it, as a scan would. */
  async function indexed(relativePath: string, content: string, in_: DocMountPoint = store): Promise<void> {
    const outcome = await processMountFile(in_, await put(relativePath, content), relativePath);
    expect(outcome.status).toBe('new');
  }

  interface LinkRow {
    id: string;
    chunkCount: number;
    allowCharacterRead: number;
    allowCharacterWrite: number;
    allowEmbed: number;
    sha256: string;
    fileSizeBytes: number;
    fileType: string;
  }

  const linkAt = (relativePath: string) =>
    db.prepare(
      `SELECT l.id, l.chunkCount, l.allowCharacterRead, l.allowCharacterWrite, l.allowEmbed,
              f.sha256, f.fileSizeBytes, f.fileType
         FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ? AND l.relativePath = ?`,
    ).get(MP, relativePath) as LinkRow | undefined;

  const chunkRows = (linkId: string) =>
    db.prepare('SELECT id, content FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex')
      .all(linkId) as Array<{ id: string; content: string }>;

  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

  const OPEN_NOTE = '# The Ledger\n\nWho arrived on the morning tide, and with what.\n';
  const CLOSED_NOTE = [
    '---',
    'character_read: false',
    '---',
    '',
    '# The Ledger',
    '',
    'Who arrived on the morning tide, with what, and what the harbour master was paid to forget.',
    '',
  ].join('\n');

  beforeEach(async () => {
    db = new Database(':memory:');
    (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
    (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

    const links = new DocMountFileLinksRepository();
    const files = new DocMountFilesRepository();
    const folders = new DocMountFoldersRepository();
    const chunks = new DocMountChunksRepository();
    const blobs = new DocMountBlobsRepository();
    // First access mints each table.
    await files.findBySha256('seed');
    await folders.findByMountPointId('seed');
    await new DocMountDocumentsRepository().findByFileId('seed');
    await chunks.findByLinkId('seed');
    await blobs.findByFileId('seed');
    await links.findByMountPointId('seed');

    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-reindex-')));
    store = folderStore();

    mockGetRepositories.mockReturnValue({
      docMountFileLinks: links,
      docMountFiles: files,
      docMountFolders: folders,
      docMountChunks: chunks,
      docMountBlobs: blobs,
      docMountPoints: { findById: jest.fn(async () => store) },
    } as never);
  });

  afterEach(async () => {
    try { db.close(); } catch { /* ignore */ }
    (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('closes a file that gained character_read: false to characters on a forced reindex', async () => {
    await indexed('ledger.md', OPEN_NOTE);
    expect(linkAt('ledger.md')).toMatchObject({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });

    await put('ledger.md', CLOSED_NOTE);
    const result = await reindexLinks(store, { force: true });

    expect(result).toMatchObject({ processed: 1, succeeded: 1, failed: 0, errors: [] });
    expect(linkAt('ledger.md')).toMatchObject({ allowCharacterRead: 0 });
  });

  it('records the new SHA-256 and size of a file changed on disk, and its chunks', async () => {
    await indexed('ledger.md', OPEN_NOTE);
    const before = linkAt('ledger.md')!;
    expect(before).toMatchObject({ sha256: sha256(OPEN_NOTE), fileSizeBytes: Buffer.byteLength(OPEN_NOTE) });

    await put('ledger.md', CLOSED_NOTE);
    const result = await reindexLinks(store, { force: true });

    expect(result).toMatchObject({ processed: 1, succeeded: 1 });
    const after = linkAt('ledger.md')!;
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({
      sha256: sha256(CLOSED_NOTE),
      fileSizeBytes: Buffer.byteLength(CLOSED_NOTE),
      fileType: 'markdown',
    });
    const rows = chunkRows(after.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(after.chunkCount).toBe(rows.length);
    expect(rows.map(r => r.content).join('\n')).toContain('paid to forget');
  });

  it('builds the chunks of an unchanged file again when forced, and leaves them alone when not', async () => {
    await indexed('ledger.md', OPEN_NOTE);
    const link = linkAt('ledger.md')!;
    const first = chunkRows(link.id);

    // Not forced: the file is chunked already, so it is not in the work.
    expect(await reindexLinks(store)).toMatchObject({ processed: 0, skipped: 1 });
    expect(chunkRows(link.id)).toEqual(first);

    const forced = await reindexLinks(store, { force: true });

    expect(forced).toMatchObject({ processed: 1, succeeded: 1, failed: 0 });
    const again = chunkRows(link.id);
    expect(again.map(r => r.content)).toEqual(first.map(r => r.content));
    expect(again.map(r => r.id)).not.toEqual(first.map(r => r.id));
    expect(linkAt('ledger.md')).toMatchObject({ id: link.id, chunkCount: first.length, sha256: sha256(OPEN_NOTE) });
  });

  it('chunks a link that has no chunks without being forced, though its bytes are unchanged', async () => {
    await indexed('ledger.md', OPEN_NOTE);
    const link = linkAt('ledger.md')!;
    db.prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(link.id);
    db.prepare('UPDATE doc_mount_file_links SET chunkCount = 0 WHERE id = ?').run(link.id);

    const result = await reindexLinks(store);

    expect(result).toMatchObject({ processed: 1, succeeded: 1 });
    expect(chunkRows(link.id).length).toBeGreaterThan(0);
    expect(linkAt('ledger.md')!.chunkCount).toBe(chunkRows(link.id).length);
  });

  it('leaves alone a file the store\'s patterns no longer admit', async () => {
    const withJson = folderStore({ includePatterns: [...folderStore().includePatterns, '*.json'] });
    await indexed('data.json', '{"harbour": "east"}', withJson);
    const link = linkAt('data.json')!;
    const before = chunkRows(link.id);

    // The same store with `*.json` taken out of its patterns again.
    const result = await reindexLinks(store, { force: true });

    expect(result).toMatchObject({ processed: 0, skipped: 1 });
    expect(chunkRows(link.id)).toEqual(before);
  });

  it('counts a file that has left the folder as failed and goes on to the next', async () => {
    await indexed('gone.md', OPEN_NOTE);
    await indexed('kept.md', `${OPEN_NOTE}\nAnd a second page.\n`);
    await fs.rm(path.join(root, 'gone.md'));

    const result = await reindexLinks(store, { force: true });

    expect(result).toMatchObject({ processed: 2, succeeded: 1, failed: 1 });
    expect(result.errors).toEqual([{ relativePath: 'gone.md', error: expect.stringMatching(/ENOENT/) }]);
  });

  it('narrows a folder store to the scope too', async () => {
    await indexed('lore/a.md', OPEN_NOTE);
    await indexed('other/b.md', `${OPEN_NOTE}\nElsewhere.\n`);
    await put('lore/a.md', CLOSED_NOTE);
    await put('other/b.md', CLOSED_NOTE);

    const result = await reindexLinks(store, { path: 'Lore', force: true });

    expect(result).toMatchObject({ processed: 1, succeeded: 1, skipped: 0 });
    expect(linkAt('lore/a.md')!.allowCharacterRead).toBe(0);
    expect(linkAt('other/b.md')!.allowCharacterRead).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// enqueueEmbeddingJobsScoped
// ---------------------------------------------------------------------------

describe('enqueueEmbeddingJobsScoped', () => {
  it('enqueues jobs for un-embedded chunks under all links by default', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1' }), link({ id: 'l-2' })],
      chunks: [
        chunk('c-1', 'l-1', false),
        chunk('c-2', 'l-1', true),
        chunk('c-3', 'l-2', false),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await enqueueEmbeddingJobsScoped(mp());

    expect(result.queued).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.jobs).toHaveLength(2);
    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(2);
  });

  it('narrows to chunks under a path prefix', async () => {
    const repos = makeRepos({
      links: [
        link({ id: 'l-1', relativePath: 'Knowledge/a.md' }),
        link({ id: 'l-2', relativePath: 'Other/b.md' }),
      ],
      chunks: [
        chunk('c-1', 'l-1', false),
        chunk('c-2', 'l-2', false),
      ],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await enqueueEmbeddingJobsScoped(mp(), { path: 'Knowledge' });

    expect(result.queued).toBe(1);
    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'c-1' }),
    );
  });

  it('with --force, includes chunks that already have embeddings', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1' })],
      chunks: [chunk('c-1', 'l-1', true), chunk('c-2', 'l-1', true)],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await enqueueEmbeddingJobsScoped(mp(), { force: true });

    expect(result.queued).toBe(2);
    expect(mockEnqueueEmbeddingGenerate).toHaveBeenCalledTimes(2);
  });

  it('throws if no embedding profile is configured', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1' })],
      chunks: [chunk('c-1', 'l-1', false)],
      profiles: [],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    await expect(enqueueEmbeddingJobsScoped(mp())).rejects.toThrow(/No default embedding profile/);
  });

  it('returns zero queued (all-skipped) when there are no unembedded chunks', async () => {
    const repos = makeRepos({
      links: [link({ id: 'l-1' })],
      chunks: [chunk('c-1', 'l-1', true)],
    });
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>);

    const result = await enqueueEmbeddingJobsScoped(mp());

    expect(result.queued).toBe(0);
    expect(result.skipped).toBe(1);
    expect(mockEnqueueEmbeddingGenerate).not.toHaveBeenCalled();
  });
});
