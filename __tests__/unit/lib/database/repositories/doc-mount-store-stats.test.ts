/**
 * @jest-environment node
 *
 * A store's stats pass and embedding pass count in SQL; they never build a
 * row per file or chunk.
 *
 * Every write to a database-backed store ends in `refreshStats` and
 * `enqueueEmbeddingJobsForMountPoint`. Both are coalesced per store, which
 * bounds how many run at once but not how many run: a steady stream of
 * writes (a Search & Replace rewriting 1,500 documents) starts about one
 * pass per write. Each stats pass used to hydrate every link row and every
 * chunk row of the store — embeddings decoded into Float32Arrays — only to
 * take the lengths of the lists, and each embedding pass decoded every
 * vector to find the chunks that had none. On a live instance that ran the
 * parent past its 4 GB heap within seconds of starting the replace.
 *
 * Runs the real repositories against a real in-memory SQLite database.
 *
 * Guards:
 *   - lib/database/repositories/doc-mount-points.repository.ts (refreshStats)
 *   - lib/database/repositories/doc-mount-files.repository.ts (countByMountPointId)
 *   - lib/database/repositories/doc-mount-chunks.repository.ts
 *     (countByMountPointId, findUnembeddedByMountPointId)
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'path';
import { createHash } from 'crypto';

// The real binding, by absolute path: a bare `require` of either driver name
// is mapped to the in-memory fake in `__mocks__/better-sqlite3.ts`, which
// stores nothing. The CLI package's copy is preferred where it is installed.
function loadDriver(): any {
  try {
    return require(path.join(
      __dirname, '..', '..', '..', '..', '..',
      'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers'
    ));
  } catch {
    return require(path.join(__dirname, '..', '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));
  }
}
const Database = loadDriver();

import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountPointsRepository } from '@/lib/database/repositories/doc-mount-points.repository';

// `refreshStats` reaches the other repositories through the container; hand
// it the real ones this test built.
const container: { docMountFiles?: DocMountFilesRepository; docMountChunks?: DocMountChunksRepository } = {};
jest.mock('@/lib/database/repositories/index', () => ({
  getRepositories: () => container,
}));

const shaOf = (s: string) => createHash('sha256').update(Buffer.from(s, 'utf-8')).digest('hex');

let db: any;
let links: DocMountFileLinksRepository;
let files: DocMountFilesRepository;
let chunks: DocMountChunksRepository;
let points: DocMountPointsRepository;

async function writeDoc(mountPointId: string, relativePath: string, content: string) {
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

async function addChunk(linkId: string, mountPointId: string, chunkIndex: number) {
  return chunks.create({
    linkId,
    mountPointId,
    chunkIndex,
    content: `chunk ${chunkIndex} of ${linkId}`,
    tokenCount: 4,
    headingContext: null,
    embedding: null,
  });
}

function storeStats(id: string) {
  return db.prepare(
    'SELECT fileCount, chunkCount, totalSizeBytes FROM doc_mount_points WHERE id = ?'
  ).get(id) as { fileCount: number; chunkCount: number; totalSizeBytes: number };
}

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  files = new DocMountFilesRepository();
  chunks = new DocMountChunksRepository();
  points = new DocMountPointsRepository();
  container.docMountFiles = files;
  container.docMountChunks = chunks;
  await files.findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await chunks.findByLinkId('seed');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

/** Two stores: three documents and four chunks in the first, one of each in the second. */
async function seedTwoStores() {
  const store = await points.create({ name: 'Harbour Records', basePath: '', mountType: 'database' } as never);
  const other = await points.create({ name: 'Lighthouse Logs', basePath: '', mountType: 'database' } as never);

  const a = await writeDoc(store.id, 'notes/a.md', 'The harbour master keeps a ledger.');
  const b = await writeDoc(store.id, 'notes/b.md', 'Customs house, second floor.');
  const c = await writeDoc(store.id, 'c.md', 'Tide tables.');
  const x = await writeDoc(other.id, 'x.md', 'The lamp is trimmed at dusk.');

  await addChunk(a.id, store.id, 0);
  await addChunk(a.id, store.id, 1);
  await addChunk(b.id, store.id, 0);
  const embedded = await addChunk(c.id, store.id, 0);
  await chunks.updateEmbedding(embedded.id, new Float32Array([0.1, 0.2, 0.3]));
  await addChunk(x.id, other.id, 0);
  for (const [linkId, count] of [[a.id, 2], [b.id, 1], [c.id, 1], [x.id, 1]] as const) {
    db.prepare('UPDATE doc_mount_file_links SET chunkCount = ? WHERE id = ?').run(count, linkId);
  }

  const bytes = ['The harbour master keeps a ledger.', 'Customs house, second floor.', 'Tide tables.']
    .reduce((sum, text) => sum + Buffer.byteLength(text, 'utf-8'), 0);
  return { store, other, embeddedChunkId: embedded.id, bytes };
}

describe('counting a store in SQL', () => {
  it('counts files, their size and their recorded chunks for one store only', async () => {
    const { store, bytes } = await seedTwoStores();
    expect(await files.countByMountPointId(store.id)).toEqual({ files: 3, bytes, linkChunks: 4 });
    expect(await files.countByMountPointId('no-such-store')).toEqual({ files: 0, bytes: 0, linkChunks: 0 });
  });

  it('counts a store\'s chunks', async () => {
    const { store, other } = await seedTwoStores();
    expect(await chunks.countByMountPointId(store.id)).toBe(4);
    expect(await chunks.countByMountPointId(other.id)).toBe(1);
  });

  it('lists only the chunks that have no vector, by id and link', async () => {
    const { store, embeddedChunkId } = await seedTwoStores();
    const unembedded = await chunks.findUnembeddedByMountPointId(store.id);
    expect(unembedded).toHaveLength(3);
    expect(unembedded.map(chunk => chunk.id)).not.toContain(embeddedChunkId);
    for (const chunk of unembedded) {
      expect(Object.keys(chunk).sort()).toEqual(['id', 'linkId']);
    }
  });
});

describe('refreshStats', () => {
  it('writes the store\'s counts without building a row per file or chunk', async () => {
    const { store, bytes } = await seedTwoStores();
    const fileRows = jest.spyOn(files, 'findByMountPointId');
    const chunkRows = jest.spyOn(chunks, 'findByMountPointId');

    await points.refreshStats(store.id);

    expect(storeStats(store.id)).toEqual({ fileCount: 3, chunkCount: 4, totalSizeBytes: bytes });
    expect(fileRows).not.toHaveBeenCalled();
    expect(chunkRows).not.toHaveBeenCalled();
  });

  it('leaves the stats as they were when the store cannot be counted', async () => {
    const { store } = await seedTwoStores();
    await points.refreshStats(store.id);
    const before = storeStats(store.id);
    jest.spyOn(files, 'countByMountPointId').mockResolvedValue(null);

    await points.refreshStats(store.id);

    expect(storeStats(store.id)).toEqual(before);
  });
});
