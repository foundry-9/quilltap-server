/**
 * A link's chunks are filed under the store the link lives in.
 *
 * `doc_mount_chunks.mountPointId` is denormalised off the link row, and both
 * searches select chunks by it. A database → database move changes the link's
 * store, so `moveLink` (`doc-mount-file-links.repository.ts`) moves the link
 * and its chunks in one transaction and drops both stores' cached chunks once
 * it commits; `file-ops.moveFile` goes through it.
 *
 * Covers:
 *   - a moved link's chunks follow it to the destination store;
 *   - a search scoped to the source store no longer returns them;
 *   - emptying the source store leaves them, and leaves any chunk whose live
 *     link sits in another store;
 *   - the maintenance sweep re-files a chunk whose store differs from its
 *     link's.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas
 * (`generateDDL`), which carry no foreign keys.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { DocMountFileLinksRepository, removeMountLinksTx } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { moveFile } from '@/lib/mount-index/file-ops';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
// file-ops reaches these on other branches; none is the subject here.
jest.mock('@/lib/mount-index/scanner', () => ({ processMountFile: jest.fn() }));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));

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
  throw new Error('doc-mount-move-link.test: no real SQLite binding available');
}
const Database = loadDriver();

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');

const MP_A = randomUUID();
const MP_B = randomUUID();
const LORE = '# Harbour\nThe lamplighter keeps a ledger of every lantern.';

let db: any;

/** Clear a store of its links, as the swap of its contents and its delete do. */
const emptyStore = (mountPointId: string) => db.transaction(() => removeMountLinksTx(db, mountPointId))();
let links: DocMountFileLinksRepository;
let chunks: DocMountChunksRepository;
let documents: DocMountDocumentsRepository;

async function writeDoc(mountPointId: string, relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId,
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

/** An embedded chunk of `linkId`, filed under `mountPointId`. */
async function addChunk(linkId: string, mountPointId: string, content = 'the lamplighter keeps a ledger'): Promise<string> {
  const [chunk] = await chunks.bulkInsert([{
    linkId,
    mountPointId,
    chunkIndex: 0,
    content,
    tokenCount: 6,
    headingContext: null,
    embedding: new Float32Array([0.6, 0.8]),
  }]);
  return chunk.id;
}

const chunkMount = (chunkId: string): string | undefined =>
  (db.prepare('SELECT mountPointId FROM doc_mount_chunks WHERE id = ?').get(chunkId) as { mountPointId: string } | undefined)
    ?.mountPointId;

const linkMount = (linkId: string): string | undefined =>
  (db.prepare('SELECT mountPointId FROM doc_mount_file_links WHERE id = ?').get(linkId) as { mountPointId: string } | undefined)
    ?.mountPointId;

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  chunks = new DocMountChunksRepository();
  const folders = new DocMountFoldersRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await folders.findByMountPointId('seed');
  documents = new DocMountDocumentsRepository();
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  // The sweep asks which stores exist; both of these do.
  db.exec('CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT)');
  db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?), (?, ?)').run(MP_A, 'Store A', MP_B, 'Store B');

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountChunks: chunks,
    docMountFolders: folders,
    // The database store's move reads the document it is moving.
    docMountDocuments: documents,
    docMountPoints: {
      findById: async (id: string) =>
        id === MP_A || id === MP_B ? { id, name: id === MP_A ? 'Store A' : 'Store B', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' } : null,
    },
  } as never);
  jest.mocked(invalidateMountPoint).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('a database → database move', () => {
  it('a moved link\'s chunks follow it to the destination store', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);

    const result = await moveFile({
      sourceMountPointId: MP_A,
      sourcePath: 'harbour.md',
      destMountPointId: MP_B,
      destPath: 'harbour.md',
    });

    expect(result.strategy).toBe('db-link');
    expect(linkMount(link.id)).toBe(MP_B);
    expect(chunkMount(chunkId)).toBe(MP_B);
  });

  it('a search scoped to the source store no longer returns the moved document', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    await addChunk(link.id, MP_A);

    await moveFile({ sourceMountPointId: MP_A, sourcePath: 'harbour.md', destMountPointId: MP_B, destPath: 'harbour.md' });

    expect(await chunks.searchContent('lamplighter', [MP_A], 10)).toEqual([]);
    expect(await chunks.findAllWithEmbeddingsByMountPointIds([MP_A])).toEqual([]);

    const fromDest = await chunks.searchContent('lamplighter', [MP_B], 10);
    expect(fromDest.map(m => m.linkId)).toEqual([link.id]);
    expect((await chunks.findAllWithEmbeddingsByMountPointIds([MP_B])).map(c => c.linkId)).toEqual([link.id]);
  });

  it('emptying the source store afterwards leaves the moved document\'s chunks', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);
    await moveFile({ sourceMountPointId: MP_A, sourcePath: 'harbour.md', destMountPointId: MP_B, destPath: 'harbour.md' });

    emptyStore(MP_A);

    expect(chunkMount(chunkId)).toBe(MP_B);
  });
});

describe('moveLink', () => {
  it('moves the link and its chunks together and drops both stores\' cached chunks', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const first = await addChunk(link.id, MP_A);
    const second = await addChunk(link.id, MP_A, 'every lantern in the harbour');
    jest.mocked(invalidateMountPoint).mockClear();

    const moved = await links.moveLink(link.id, {
      mountPointId: MP_B,
      relativePath: 'quay/harbour.md',
      fileName: 'harbour.md',
      folderId: null,
    });

    expect(moved).toMatchObject({ id: link.id, mountPointId: MP_B, relativePath: 'quay/harbour.md', fileName: 'harbour.md' });
    expect(chunkMount(first)).toBe(MP_B);
    expect(chunkMount(second)).toBe(MP_B);
    const invalidated = jest.mocked(invalidateMountPoint).mock.calls.map(c => c[0]).sort();
    expect(invalidated).toEqual([MP_A, MP_B].sort());
  });

  it('a rename inside one store leaves the chunks, and the store\'s cached chunks, alone', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);
    jest.mocked(invalidateMountPoint).mockClear();

    const moved = await links.moveLink(link.id, { mountPointId: MP_A, relativePath: 'quay.md', fileName: 'quay.md', folderId: null });

    expect(moved?.relativePath).toBe('quay.md');
    expect(chunkMount(chunkId)).toBe(MP_A);
    expect(invalidateMountPoint).not.toHaveBeenCalled();
  });

  it('answers null for a link that is not there', async () => {
    expect(
      await links.moveLink(randomUUID(), { mountPointId: MP_B, relativePath: 'x.md', fileName: 'x.md', folderId: null }),
    ).toBeNull();
    expect(invalidateMountPoint).not.toHaveBeenCalled();
  });

  it('moves nothing when the destination path is taken', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);
    await writeDoc(MP_B, 'harbour.md', '# Another harbour');

    await expect(
      links.moveLink(link.id, { mountPointId: MP_B, relativePath: 'HARBOUR.md', fileName: 'HARBOUR.md', folderId: null }),
    ).rejects.toThrow(/UNIQUE/i);

    expect(linkMount(link.id)).toBe(MP_A);
    expect(chunkMount(chunkId)).toBe(MP_A);
  });
});

describe('deleting one chunk by id', () => {
  it('drops the cached chunks of the store the chunk was filed under', async () => {
    const link = await writeDoc(MP_A, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);
    jest.mocked(invalidateMountPoint).mockClear();

    expect(await chunks.delete(chunkId)).toBe(true);

    expect(chunkMount(chunkId)).toBeUndefined();
    expect(jest.mocked(invalidateMountPoint).mock.calls).toEqual([[MP_A]]);
  });

  it('drops nothing when there was no such chunk', async () => {
    expect(await chunks.delete(randomUUID())).toBe(false);
    expect(invalidateMountPoint).not.toHaveBeenCalled();
  });
});

describe('chunks already filed under the wrong store', () => {
  /** A chunk left under A by a move made before chunks followed their link. */
  async function staleChunk() {
    const link = await writeDoc(MP_B, 'harbour.md', LORE);
    const chunkId = await addChunk(link.id, MP_A);
    return { link, chunkId };
  }

  it('emptying a store keeps a chunk whose live link sits in another store', async () => {
    const { chunkId } = await staleChunk();
    const strayId = await addChunk(randomUUID(), MP_A, 'its link was deleted long ago');

    const counts = emptyStore(MP_A);

    expect(chunkMount(chunkId)).toBe(MP_A);
    // A chunk under the store whose link is gone still leaves with the store.
    expect(chunkMount(strayId)).toBeUndefined();
    expect(counts.chunks).toBe(1);
  });

  it('the maintenance sweep re-files it under its link\'s store', async () => {
    const { chunkId } = await staleChunk();
    const settled = await addChunk((await writeDoc(MP_A, 'quay.md', '# Quay')).id, MP_A);
    jest.mocked(invalidateMountPoint).mockClear();

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept.chunksRefiled).toBe(1);
    expect(chunkMount(chunkId)).toBe(MP_B);
    expect(chunkMount(settled)).toBe(MP_A);
    expect(swept).toMatchObject({ links: 0, folders: 0, documents: 0, chunks: 0 });
  });
});
