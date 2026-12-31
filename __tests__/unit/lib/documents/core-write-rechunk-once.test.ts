/**
 * One write, one re-chunk. `writeDocument` hands a database-store write to the
 * store's own writer (`writeDatabaseDocument`), which re-chunks the document
 * and its hard-link siblings before it returns (`reindexAfterDatabaseWrite`).
 * The core's refresh that follows must not build the same chunks again; it
 * still enqueues embeddings and refreshes the store's stats, once.
 *
 * The store's writer does not re-chunk inside the forked job child, so there
 * the core's refresh still runs its own pass: what ran in the child before
 * runs there now.
 *
 * Runs the real core, the real resolver write and the real store writer, with
 * the repositories and the chunker (`reindexSingleFile`) mocked.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import { writeDocument, renameDocument } from '@/lib/documents/core';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getRepositories } from '@/lib/repositories/factory';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { reindexLinkGroupSiblings } from '@/lib/mount-index/link-groups';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { emitDocumentWritten } from '@/lib/mount-index/db-store-events';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn() }));
jest.mock('@/lib/mount-index/link-groups', () => ({ reindexLinkGroupSiblings: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
}));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(), assertRoomToSave: jest.fn() }));

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

const refreshStats = jest.fn();
const linkDocumentContent = jest.fn();

function db(relativePath: string) {
  return {
    absolutePath: '',
    scope: 'document_store',
    mountPointId: 'mp-db',
    mountPointName: 'Archive',
    mountType: 'database',
    relativePath,
  } as never;
}

let savedJobChild: string | undefined;

beforeEach(() => {
  jest.clearAllMocks();
  savedJobChild = process.env.QUILLTAP_JOB_CHILD;
  delete process.env.QUILLTAP_JOB_CHILD;
  jest.mocked(reindexSingleFile).mockResolvedValue(undefined);
  jest.mocked(reindexLinkGroupSiblings).mockResolvedValue(0);
  jest.mocked(enqueueEmbeddingJobsForMountPoint).mockResolvedValue(0 as never);
  refreshStats.mockResolvedValue(undefined);
  linkDocumentContent.mockResolvedValue({});
  jest.mocked(getRepositories).mockReturnValue({
    docMountDocuments: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
    docMountBlobs: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
    docMountFileLinks: { findShutStoreOfHardLink: async () => null, linkDocumentContent, findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
    docMountPoints: { refreshStats, findById: jest.fn(async () => ({ id: 'mp-fs', name: 'Store', basePath: os.tmpdir(), enabled: true, conversionStatus: 'idle' })) },
  } as never);
});

afterEach(() => {
  if (savedJobChild === undefined) delete process.env.QUILLTAP_JOB_CHILD;
  else process.env.QUILLTAP_JOB_CHILD = savedJobChild;
});

describe('a write to a database store', () => {
  it('re-chunks the document exactly once, and its hard-link siblings exactly once', async () => {
    await writeDocument(db('Notes/a.md'), '# A\n\nbody');
    await flush();

    expect(linkDocumentContent).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-db', 'Notes/a.md', '');
    expect(reindexLinkGroupSiblings).toHaveBeenCalledTimes(1);
    expect(reindexLinkGroupSiblings).toHaveBeenCalledWith('mp-db', 'Notes/a.md');
  });

  it('still enqueues embeddings and refreshes the store\'s stats, once each', async () => {
    await writeDocument(db('Notes/a.md'), '# A\n\nbody');
    await flush();

    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledTimes(1);
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('mp-db');
    expect(refreshStats).toHaveBeenCalledTimes(1);
    expect(refreshStats).toHaveBeenCalledWith('mp-db');
    expect(emitDocumentWritten).toHaveBeenCalledTimes(1);
  });

  it('in the job child the core builds no chunks either: the write is only buffered, so a re-chunk would read the old revision', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';

    await writeDocument(db('Notes/a.md'), '# A\n\nbody');
    await flush();

    // The store's writer leaves the link at chunkCount 0 and the parent
    // builds the chunks once the batch commits. A pass here would buffer
    // index rows built from the previous revision, and the parent would
    // apply them on top of the link the write just repointed.
    expect(reindexSingleFile).not.toHaveBeenCalled();
    expect(reindexLinkGroupSiblings).not.toHaveBeenCalled();
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledTimes(1);
    expect(refreshStats).toHaveBeenCalledTimes(1);
  });
});

describe('a write to a filesystem store', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-rechunk-once-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const disk = (relativePath: string) => ({
    absolutePath: path.join(dir, relativePath),
    scope: 'document_store',
    mountPointId: 'mp-fs',
    mountPointName: 'Shelf',
    mountType: 'filesystem',
    relativePath,
  }) as never;

  it('is re-chunked once, by the core (the disk writer builds no chunks)', async () => {
    await writeDocument(disk('a.md'), 'body');
    await flush();

    expect(reindexSingleFile).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'a.md', path.join(dir, 'a.md'));
    expect(reindexLinkGroupSiblings).toHaveBeenCalledTimes(1);
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledTimes(1);
  });

  it('a file moved on disk is re-chunked at its new path', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'body');

    await expect(renameDocument(disk('a.md'), disk('b.md'))).resolves.toEqual({ ok: true });
    await flush();

    expect(reindexSingleFile).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'b.md', path.join(dir, 'b.md'));
  });

  it('a file the index holds keeps its link: it is re-pointed, then re-chunked once at its new path', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'body');
    const moveLink = jest.fn().mockResolvedValue({ id: 'link-a' });
    jest.mocked(getRepositories).mockReturnValue({
      docMountDocuments: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
    docMountBlobs: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
      docMountFileLinks: {
        findShutStoreOfHardLink: async () => null,
        linkDocumentContent,
        moveLink,
        findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) =>
          (rel === 'a.md' ? { id: 'link-a', fileId: 'file-a', fileType: 'markdown', relativePath: 'a.md' } : null)),
      },
      docMountPoints: { refreshStats, findById: jest.fn(async () => ({ id: 'mp-fs', name: 'Store', basePath: os.tmpdir(), enabled: true, conversionStatus: 'idle' })) },
    } as never);

    await expect(renameDocument(disk('a.md'), disk('b.md'))).resolves.toEqual({ ok: true });
    await flush();

    expect(moveLink).toHaveBeenCalledWith('link-a', { mountPointId: 'mp-fs', relativePath: 'b.md', fileName: 'b.md', folderId: null });
    expect(reindexSingleFile).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'b.md', path.join(dir, 'b.md'));
  });
});
