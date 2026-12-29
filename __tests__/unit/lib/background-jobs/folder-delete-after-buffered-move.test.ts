/**
 * Moving files and deleting folders in one autonomous turn (#1110), end to end
 * over a real mount index: the job child's repository proxy buffers both, and
 * the parent applies them when the turn commits.
 *
 * Before the fix the folder a file had just been moved into looked empty, its
 * row was deleted, and the file's link was left naming a folder that was gone.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

import { getRepositories as realRepositories } from '@/lib/database/repositories';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as locatedRepositories } from '@/lib/repositories/locator';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import {
  createDatabaseFolder,
  deleteDatabaseDocument,
  deleteDatabaseFolder,
  moveDatabaseDocument,
  moveDatabaseFolder,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { renameDocument } from '@/lib/documents/core';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STORE = randomUUID();
const HARBOR = 'notes/harbor.md';
const FOLDER_DELETE = 'docMountFolders.delete';

let db: any;
let repos: any;

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(process_: 'parent' | 'child') {
  if (process_ === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  const container = process_ === 'child' ? getChildRepositoriesProxy() : repos;
  jest.mocked(getRepositories).mockReturnValue(container as never);
  jest.mocked(locatedRepositories).mockReturnValue(container as never);
}

/**
 * Run a turn in the child, let the parent do `meanwhile`, then apply what the
 * turn buffered. Gives back the buffered methods.
 */
async function turn(work: () => Promise<void>, meanwhile?: () => Promise<unknown>): Promise<string[]> {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => {
      await work();
      return flushPendingWrites();
    });
  } finally {
    be('parent');
  }
  await meanwhile?.();
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', 'chat-1');
  return writes.map((w) => w.method);
}

const folders = (): Array<{ id: string; parentId: string | null; path: string }> =>
  db.prepare('SELECT id, parentId, path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY path').all(STORE);
const folderPaths = () => folders().map((f) => f.path);
const filePaths = () =>
  db.prepare('SELECT relativePath FROM doc_mount_file_links ORDER BY relativePath').all().map((l: any) => l.relativePath);

const refuseNotEmpty = (folder: string) =>
  expect(deleteDatabaseFolder(STORE, folder)).rejects.toMatchObject({ code: 'NOT_EMPTY' });

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  repos = {
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
    characters: { findByStorePointerRaw: async () => null, findById: async () => null, findByIdRaw: async () => null },
    chats: { findById: async () => null },
    docMountPoints: {
      findById: async (id: string) => ({
        id, name: 'Papers', mountType: 'database', storeType: 'documents', enabled: true, conversionStatus: 'idle',
        includePatterns: [], excludePatterns: [],
      }),
      findAll: async () => [],
      findEnabled: async () => [],
      refreshStats: async () => undefined,
    },
  };
  jest.mocked(realRepositories).mockReturnValue(repos);
  jest.mocked(getRawDatabase).mockReturnValue({ exec: jest.fn() } as never);
  be('parent');
  // The tables are made on first use.
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await repos.docMountFileLinks.findByMountPointId('seed');

  await createDatabaseFolder(STORE, 'Archive');
  await writeDatabaseDocument(STORE, HARBOR, 'The tide is out.\n');
});

// After every batch each file and folder sits in the folder its path names.
afterEach(() => {
  const rows = folders();
  const pathOf = (id: string | null) => (id === null ? '.' : rows.find((f) => f.id === id)?.path);
  const dirname = (p: string) => path.posix.dirname(p).toLowerCase();
  const links = db.prepare('SELECT relativePath, folderId FROM doc_mount_file_links').all();
  try {
    expect(links.map((l: any) => pathOf(l.folderId)?.toLowerCase())).toEqual(links.map((l: any) => dirname(l.relativePath)));
    expect(rows.map((f) => pathOf(f.parentId)?.toLowerCase())).toEqual(rows.map((f) => dirname(f.path)));
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    db.close();
    delete (globalThis as any).__quilltapMountIndexDatabase;
    delete (globalThis as any).__quilltapMountIndexDegraded;
  }
});

describe('a folder the turn has put something in', () => {
  it.each(['Archive/harbor.md', 'archive/harbor.md', 'Archive/old/harbor.md'])('is refused after a move to %s', async (to) => {
    const buffered = await turn(async () => {
      await moveDatabaseDocument(STORE, HARBOR, to);
      await refuseNotEmpty('Archive');
    });
    expect(buffered).not.toContain(FOLDER_DELETE);
    expect(folderPaths()).toContain('Archive');
    expect(filePaths()).toEqual([to]);
  });

  it('is refused when its last file was deleted before the move', async () => {
    await writeDatabaseDocument(STORE, 'Archive/pier.md', 'The pier is long.\n');
    const buffered = await turn(async () => {
      await deleteDatabaseDocument(STORE, 'Archive/pier.md');
      await moveDatabaseDocument(STORE, HARBOR, 'Archive/harbor.md');
      await refuseNotEmpty('Archive');
    });
    expect(buffered).not.toContain(FOLDER_DELETE);
    expect(filePaths()).toEqual(['Archive/harbor.md']);
  });

  it('is refused after an empty folder is made in it', async () => {
    await turn(async () => {
      await createDatabaseFolder(STORE, 'Archive/old');
      await refuseNotEmpty('Archive');
    });
    expect(folderPaths()).toEqual(['Archive', 'Archive/old', 'notes']);
  });

  it('is refused after an empty folder is moved into it', async () => {
    await createDatabaseFolder(STORE, 'Drafts');
    await turn(async () => {
      await moveDatabaseFolder(STORE, 'Drafts', 'Archive/Drafts');
      await refuseNotEmpty('Archive');
    });
    expect(folderPaths()).toEqual(['Archive', 'Archive/Drafts', 'notes']);
  });
});

describe('an uploaded picture moved in the turn (#1131)', () => {
  const at = (relativePath: string) => ({
    absolutePath: '', scope: 'document_store', mountPointId: STORE, mountPointName: 'Papers', mountType: 'database', relativePath,
  }) as never;

  it('lands when the turn ends, with its link and caption', async () => {
    const data = Buffer.from('a picture of the harbor');
    const { link } = await repos.docMountFileLinks.linkBlobContent({
      mountPointId: STORE, relativePath: 'Maps/harbor.webp', fileName: 'harbor.webp', folderId: null, fileType: 'blob',
      originalFileName: 'harbor.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
      sha256: createHash('sha256').update(data).digest('hex'), data, description: 'The harbor at dusk',
    });

    const buffered = await turn(async () => {
      expect(await renameDocument(at('Maps/harbor.webp'), at('Archive/harbor.webp'))).toEqual({ ok: true });
      expect(filePaths()).toContain('Maps/harbor.webp');
    });

    expect(buffered).toContain('docMountFileLinks.moveLink');
    expect(filePaths()).toEqual(['Archive/harbor.webp', HARBOR]);
    expect(await repos.docMountFileLinks.findByMountPointAndPath(STORE, 'Archive/harbor.webp'))
      .toMatchObject({ id: link.id, description: 'The harbor at dusk' });
  });
});

describe('a folder the turn has put nothing in', () => {
  it.each(['Letters/harbor.md', 'Archive2/harbor.md'])('is deleted after a move to %s', async (to) => {
    await turn(async () => {
      await moveDatabaseDocument(STORE, HARBOR, to);
      await expect(deleteDatabaseFolder(STORE, 'Archive')).resolves.toEqual({ deleted: true });
    });
    expect(folderPaths()).toEqual([path.posix.dirname(to), 'notes']);
    expect(filePaths()).toEqual([to]);
  });

  it('is deleted when the file moved into it was deleted again', async () => {
    await turn(async () => {
      await moveDatabaseDocument(STORE, HARBOR, 'Archive/harbor.md');
      await deleteDatabaseDocument(STORE, HARBOR);
      await expect(deleteDatabaseFolder(STORE, 'Archive')).resolves.toEqual({ deleted: true });
    });
    expect(folderPaths()).toEqual(['notes']);
    expect(filePaths()).toEqual([]);
  });
});

describe('a folder deleted earlier in the turn', () => {
  it.each(['Archive/harbor.md', 'Archive/old/harbor.md'])('is made again by a move to %s', async (to) => {
    const [{ id: deletedId }] = folders();
    const buffered = await turn(async () => {
      await deleteDatabaseFolder(STORE, 'Archive');
      await moveDatabaseDocument(STORE, HARBOR, to);
    });
    expect(buffered).toContain(FOLDER_DELETE);
    expect(folderPaths()).toContain('Archive');
    expect(folders().map((f) => f.id)).not.toContain(deletedId);
    expect(filePaths()).toEqual([to]);
  });

  it('is made again when asked for, even after the turn had looked it up', async () => {
    await turn(async () => {
      await createDatabaseFolder(STORE, 'Archive');
      await deleteDatabaseFolder(STORE, 'Archive');
      await expect(deleteDatabaseFolder(STORE, 'Archive')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await createDatabaseFolder(STORE, 'Archive');
    });
    expect(folderPaths()).toEqual(['Archive', 'notes']);
  });
});

describe('a folder moved under a parent the turn has only just made', () => {
  it.each([
    ['deleted earlier in the turn', 'Archive', true],
    ['that was never there', 'Fresh', false],
    ['two levels deep', 'Fresh/deep', false],
  ])('lands under a parent %s', async (_what, parent, deleteFirst) => {
    await turn(async () => {
      if (deleteFirst) await deleteDatabaseFolder(STORE, parent);
      await moveDatabaseFolder(STORE, 'notes', `${parent}/notes`);
    });
    expect(folderPaths()).toEqual(expect.arrayContaining([parent, `${parent}/notes`]));
    expect(folderPaths()).not.toContain('notes');
    expect(filePaths()).toEqual([`${parent}/${HARBOR}`]);
  });

  it('shares a deleted parent that somebody else has filled meanwhile', async () => {
    await turn(async () => {
      await deleteDatabaseFolder(STORE, 'Archive');
      await moveDatabaseFolder(STORE, 'notes', 'Archive/notes');
    }, () => writeDatabaseDocument(STORE, 'Archive/pier.md', 'The pier is long.\n'));
    expect(folderPaths()).toEqual(['Archive', 'Archive/notes']);
    expect(filePaths()).toEqual(['Archive/notes/harbor.md', 'Archive/pier.md']);
  });
});

describe('a folder renamed to one the turn deleted', () => {
  it.each(['Archive', 'archive'])('is refused at %s, so the turn keeps its other documents', async (to) => {
    await turn(async () => {
      await writeDatabaseDocument(STORE, 'diary.md', 'Rain all day.\n');
      await deleteDatabaseFolder(STORE, 'Archive');
      await expect(moveDatabaseFolder(STORE, 'notes', to)).rejects.toMatchObject({
        code: 'CONFLICT', message: expect.stringContaining('deleted in this same turn'),
      });
    }, () => writeDatabaseDocument(STORE, 'Archive/pier.md', 'The pier is long.\n'));
    expect(folderPaths()).toEqual(['Archive', 'notes']);
    expect(filePaths()).toEqual(['Archive/pier.md', 'diary.md', HARBOR]);
  });

  it('goes through in a later turn', async () => {
    await turn(async () => { await deleteDatabaseFolder(STORE, 'Archive'); });
    await turn(async () => { await moveDatabaseFolder(STORE, 'notes', 'Archive'); });
    expect(folderPaths()).toEqual(['Archive']);
    expect(filePaths()).toEqual(['Archive/harbor.md']);
  });
});

describe('a file somebody else puts in the folder during the turn', () => {
  const pier = () => writeDatabaseDocument(STORE, 'Archive/pier.md', 'The pier is long.\n');

  it('keeps the folder', async () => {
    const [{ id }] = folders();
    await turn(async () => {
      await expect(deleteDatabaseFolder(STORE, 'Archive')).resolves.toEqual({ deleted: true });
    }, pier);
    expect(folders()[0]).toMatchObject({ id, path: 'Archive' });
    expect(filePaths()).toEqual(['Archive/pier.md', HARBOR]);
  });

  it('shares it with a file the turn moves there after the delete', async () => {
    await turn(async () => {
      await deleteDatabaseFolder(STORE, 'Archive');
      await moveDatabaseDocument(STORE, HARBOR, 'Archive/harbor.md');
    }, pier);
    expect(folderPaths()).toEqual(['Archive', 'notes']);
    expect(filePaths()).toEqual(['Archive/harbor.md', 'Archive/pier.md']);
  });
});

it('files a moved link by its path when the folder id it carries is gone', async () => {
  const link = await repos.docMountFileLinks.findByMountPointAndPath(STORE, HARBOR);
  await repos.docMountFileLinks.moveLink(link.id, {
    mountPointId: STORE, relativePath: 'Archive/harbor.md', fileName: 'harbor.md', folderId: randomUUID(),
  });
  expect(filePaths()).toEqual(['Archive/harbor.md']);
});
