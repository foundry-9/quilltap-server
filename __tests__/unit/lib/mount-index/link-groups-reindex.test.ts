/**
 * Bug 15 — `reindexLinkGroupSiblings` must actually fan a write out to the rest
 * of a hard-link group.
 *
 * The content fan-out (raw SQL inside the write transaction) always worked, but
 * the *chunk* reindex was dead: `queryJoined` never selected `l.linkGroupId`, so
 * every joined read reported `linkGroupId: undefined` and the early-out
 * (`if (!link?.linkGroupId) return 0`) fired before any sibling was re-indexed.
 * Siblings served the previous revision's chunks to search and character
 * context.
 *
 * This runs the *real* repository against a real in-memory SQLite DB (so the
 * projection is genuinely exercised) and mocks only `reindexSingleFile` — the
 * expensive chunk/embedding pass — to assert the fan-out reaches the sibling.
 * Pre-fix the read yields no group id, `reindexSingleFile` is never called, and
 * this fails.
 */

import path from 'path';
import { createHash } from 'crypto';

jest.mock('@/lib/doc-edit/reindex-file', () => ({
  reindexSingleFile: jest.fn(async () => {}),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// Root package.json aliases better-sqlite3-multiple-ciphers as better-sqlite3,
// so the real binding lives at the root alias. Load it by ABSOLUTE root path:
// jest.config's moduleNameMapper maps the bare module names to the no-op mock
// (get()→undefined, all()→[]), and the ^name$ patterns don't match an absolute
// path. A bare or nested (packages/quilltap/node_modules) require would fall
// through to the mock in CI and every query would come back empty. See
// project_jest_real_sqlite_driver_load.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

import { logger } from '@/lib/logger';
import os from 'os';
import fs from 'fs';
import { reindexLinkGroupSiblings, unlinkFileFromGroup } from '@/lib/mount-index/link-groups';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

const { reindexSingleFile } = jest.requireMock('@/lib/doc-edit/reindex-file') as {
  reindexSingleFile: jest.Mock;
};
const { publishMountChange } = jest.requireMock('@/lib/mount-index/realtime') as {
  publishMountChange: jest.Mock;
};
const { enqueueEmbeddingJobsForMountPoint } = jest.requireMock('@/lib/mount-index/embedding-scheduler') as {
  enqueueEmbeddingJobsForMountPoint: jest.Mock;
};
const refreshStats = jest.fn(async () => undefined);
/** Let the detached per-store follow-up run. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');
const V1 = '# Charter\nFirst revision.';
const V2 = '# Charter\nSecond revision, materially longer.';

let db: any;
let links: DocMountFileLinksRepository;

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

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');

  // reindexLinkGroupSiblings reads through getRepositories(); give it the real
  // link repo (so queryJoined runs for real) plus a database-mount stub so
  // sibling resolution takes the empty-absolute-path branch.
  getRepositories.mockReturnValue({
    docMountFileLinks: links,
    docMountPoints: { refreshStats, findById: async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: null, enabled: true, conversionStatus: 'idle' }) },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('Bug 15 — reindexLinkGroupSiblings fans out to hard-link siblings', () => {
  it('re-indexes the sibling of an edited hard-linked file', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    // Edit through mp-1; the content fan-out already moved mp-2 onto V2, but the
    // sibling's CHUNKS need re-rendering — that is what this call must trigger.
    await writeDoc('mp-1', 'doc.md', V2);
    const reindexed = await reindexLinkGroupSiblings('mp-1', 'doc.md');

    expect(reindexed).toBe(1);
    expect(reindexSingleFile).toHaveBeenCalledTimes(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-2', 'doc.md', '');
  });

  it('is a no-op for an ungrouped file (no siblings to re-index)', async () => {
    await writeDoc('mp-1', 'solo.md', V1);

    const reindexed = await reindexLinkGroupSiblings('mp-1', 'solo.md');

    expect(reindexed).toBe(0);
    expect(reindexSingleFile).not.toHaveBeenCalled();
  });

  it('exposes linkGroupId on the joined read (the projection the fix restores)', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    const groupId = await links.bindLinkGroup(a.id, b.id);

    const joined = await links.findByMountPointAndPath('mp-1', 'doc.md');
    expect(joined?.linkGroupId).toBe(groupId);
  });
});

describe('the stores the siblings live in (#1036)', () => {
  const link = async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);
  };

  it('are embedded, recounted and announced', async () => {
    await link();

    await reindexLinkGroupSiblings('mp-1', 'doc.md');
    await settle();

    expect(enqueueEmbeddingJobsForMountPoint.mock.calls).toEqual([['mp-2']]);
    expect(refreshStats.mock.calls).toEqual([['mp-2']]);
    expect(publishMountChange.mock.calls).toEqual([['mp-2']]);
  });

  it('include the edited file\'s own store when a sibling is there, once however many are', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    const b = await writeDoc('mp-1', 'b.md', V1);
    const c = await writeDoc('mp-1', 'c.md', V1);
    await links.bindLinkGroup(a.id, b.id);
    await links.bindLinkGroup(a.id, c.id);

    expect(await reindexLinkGroupSiblings('mp-1', 'a.md')).toBe(2);
    await settle();

    expect(enqueueEmbeddingJobsForMountPoint.mock.calls).toEqual([['mp-1']]);
    expect(publishMountChange.mock.calls).toEqual([['mp-1']]);
  });

  it('are none for an ungrouped file', async () => {
    await writeDoc('mp-1', 'solo.md', V1);

    await reindexLinkGroupSiblings('mp-1', 'solo.md');
    await settle();

    expect(enqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled();
    expect(publishMountChange).not.toHaveBeenCalled();
  });

  it('do not fail the re-index when the embedding pass does, or when the group cannot be read', async () => {
    await link();
    enqueueEmbeddingJobsForMountPoint.mockRejectedValueOnce(new Error('no queue'));

    await expect(reindexLinkGroupSiblings('mp-1', 'doc.md')).resolves.toBe(1);
    await settle();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Embedding or stats refresh failed'),
      expect.objectContaining({ mountPointId: 'mp-2' }),
    );

    jest.spyOn(links, 'findByMountPointAndPath').mockRejectedValueOnce(new Error('unreadable'));
    await expect(reindexLinkGroupSiblings('mp-1', 'doc.md')).resolves.toBe(0);
  });
});

describe('a sibling in a folder-backed store', () => {
  let base = '';
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-link-group-'));
    getRepositories.mockReturnValue({
      docMountFileLinks: links,
      docMountPoints: {
        refreshStats,
        findById: async (id: string) =>
          id === 'mp-fs'
            ? { id, name: 'Folder', mountType: 'filesystem', basePath: base, enabled: true, conversionStatus: 'idle' }
            : { id, name: 'Store', mountType: 'database', basePath: null, enabled: true, conversionStatus: 'idle' },
      },
    });
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it('is re-indexed at its path resolved inside the store\'s folder', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-fs', 'notes/doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    expect(await reindexLinkGroupSiblings('mp-1', 'doc.md')).toBe(1);
    expect(reindexSingleFile).toHaveBeenCalledWith('mp-fs', 'notes/doc.md', path.join(base, 'notes/doc.md'));
  });

  it('is skipped, never read, when its stored path leaves the store', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-fs', '../outside/doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    expect(await reindexLinkGroupSiblings('mp-1', 'doc.md')).toBe(0);
    expect(reindexSingleFile).not.toHaveBeenCalled();
  });
});

describe('unlinkFileFromGroup', () => {
  it('finds the file by its normalised path, as the other file ops do', async () => {
    const a = await writeDoc('mp-1', 'notes/a.md', V1);
    const b = await writeDoc('mp-2', 'a.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    const result = await unlinkFileFromGroup('mp-1', '/notes//a.md');

    expect(result).toMatchObject({ mountPointId: 'mp-1', path: 'notes/a.md', dissolved: true });
  });

  it('refuses a traversing path', async () => {
    await expect(unlinkFileFromGroup('mp-1', '../a.md')).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });
});
