/**
 * What a scan may delete. A scan removes from the index whatever it did not
 * find on disk, so "did not find" has to mean "is not there" and nothing
 * else. Each case here is a way it used to mean something else:
 *
 *   - the store's folder is not reachable (an unmounted drive): the walk
 *     found nothing and the whole index was deleted;
 *   - one directory could not be read: its files were deleted;
 *   - a file was re-cased on disk (`notes.md` → `Notes.md`): the old spelling
 *     was "missing" and the file was deleted, chunks and embeddings with it;
 *   - a file lost all its text: its old chunks stayed in search for good;
 *   - a file was written and indexed after the walk had passed: it was not in
 *     the walk, and was deleted (#941).
 *
 * And one thing a scan never deleted that it should: the folder row of a
 * directory that has left the disk, which the browser went on listing.
 *
 * A read of the index that fails, or a damaged row in it, removes no folder row
 * either: that is in `stores-names-and-owners.integration.test.ts`.
 *
 * Real directory, in-memory index.
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomUUID } from 'crypto';

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/mount-index/converters', () => ({
  // Markdown and text are their own plain text.
  convertBufferToPlainText: jest.fn(async (bytes: Buffer) => bytes.toString('utf-8')),
}));

// The claim is a statement of the real store repository, on a database of its own.
jest.mock('@/lib/database/backends/sqlite/mount-index-guard', () => ({ requireMountIndexDb: jest.fn() }));

import { DocMountPointsRepository } from '@/lib/database/repositories/doc-mount-points.repository';
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard';
import { everyRow } from '../../../helpers/every-row';
import { getRepositories } from '@/lib/repositories/factory';
import { processMountFile, scanMountPoint, updateMountPointTotals } from '@/lib/mount-index/scanner';
import { withIndexPathLock } from '@/lib/mount-index/index-path-lock';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface FakeLink {
  id: string;
  relativePath: string;
  fileName: string;
  folderId?: string | null;
  sha256: string;
  chunkCount: number;
  allowEmbed: boolean;
  allowCharacterRead: boolean;
  allowCharacterWrite: boolean;
}

/** ASCII-only fold: how the index compares paths. */
const fold = (p: string) => p.replace(/[A-Z]+/g, run => run.toLowerCase());

interface FakeFolder {
  id: string;
  path: string;
  parentId: string | null;
}

/** Folder rows for the given paths, each parented on the row of its own parent path when that is given too. */
function folderRows(paths: string[]): FakeFolder[] {
  const rows = paths.map(p => ({ id: `folder:${p}`, path: p, parentId: null as string | null }));
  for (const row of rows) {
    const parent = rows.find(r => r.path === path.posix.dirname(row.path));
    if (parent) row.parentId = parent.id;
  }
  return rows;
}

function makeIndex(
  initial: Array<{ relativePath: string; content: string; chunks?: number; folderId?: string }>,
  folders: FakeFolder[] = [],
) {
  const links: FakeLink[] = initial.map(f => ({
    id: randomUUID(),
    relativePath: f.relativePath,
    fileName: path.basename(f.relativePath),
    folderId: f.folderId ?? null,
    sha256: sha(f.content),
    chunkCount: f.chunks ?? 1,
    allowEmbed: true,
    allowCharacterRead: true,
    allowCharacterWrite: true,
  }));
  const chunksByLink = new Map<string, number>(links.map(l => [l.id, l.chunkCount]));
  const status: { scan?: string; error?: string } = {};

  const find = (relativePath: string) => links.find(l => fold(l.relativePath) === fold(relativePath)) ?? null;

  const repos = {
    docMountPoints: {
      updateScanStatus: jest.fn(async (_id: string, scan: string, error?: string) => {
        status.scan = scan;
        status.error = error;
      }),
      updateLastScanned: jest.fn(async () => undefined),
    },
    docMountFiles: {
      findByMountPointId: jest.fn(async () => links.map(l => ({ ...l }))),
      countByMountPointId: jest.fn(async () => ({ files: links.length, bytes: 0, linkChunks: 0 })),
    },
    docMountFolders: {
      readEveryOfMountPoint: jest.fn(async () => everyRow(folders.map(f => ({ ...f })))),
      delete: jest.fn(async (id: string) => {
        const i = folders.findIndex(f => f.id === id);
        if (i >= 0) folders.splice(i, 1);
        return i >= 0;
      }),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => links.filter(l => ids.includes(l.id)).map(l => ({ ...l }))),
      findByMountPointId: jest.fn(async () => links.map(l => ({ ...l }))),
      findByMountPointAndPath: jest.fn(async (_mp: string, relativePath: string) => {
        const link = find(relativePath);
        return link ? { ...link } : null;
      }),
      update: jest.fn(async (id: string, data: Partial<FakeLink>) => {
        const link = links.find(l => l.id === id);
        if (link) Object.assign(link, data);
        return link ?? null;
      }),
      moveLink: jest.fn(async (id: string, dest: Partial<FakeLink>) => {
        const link = links.find(l => l.id === id);
        if (link) Object.assign(link, { relativePath: dest.relativePath, fileName: dest.fileName, folderId: dest.folderId });
        return link ?? null;
      }),
      linkFilesystemFile: jest.fn(async (input: { relativePath: string; sha256: string; chunkCount?: number }) => {
        let link = find(input.relativePath);
        if (!link) {
          link = {
            id: randomUUID(),
            relativePath: input.relativePath,
            fileName: path.basename(input.relativePath),
            sha256: input.sha256,
            chunkCount: input.chunkCount ?? 0,
            allowEmbed: true,
            allowCharacterRead: true,
            allowCharacterWrite: true,
          };
          links.push(link);
        } else {
          link.relativePath = input.relativePath;
          link.fileName = path.basename(input.relativePath);
          link.sha256 = input.sha256;
          link.chunkCount = input.chunkCount ?? 0;
        }
        return { ...link };
      }),
      deleteWithGC: jest.fn(async (id: string) => {
        const i = links.findIndex(l => l.id === id);
        if (i >= 0) links.splice(i, 1);
        chunksByLink.delete(id);
        return { fileId: null, fileGC: true };
      }),
    },
    docMountChunks: {
      replaceForLink: jest.fn(async (linkId: string, _mp: string, rows: unknown[]) => {
        chunksByLink.set(linkId, rows.length);
        const link = links.find(l => l.id === linkId);
        if (link) link.chunkCount = rows.length;
        return rows.length;
      }),
    },
  };

  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return { links, folders, chunksByLink, status, repos };
}

let root: string;

function store(basePath: string): DocMountPoint {
  return {
    id: 'mp-1',
    name: 'Notes',
    basePath,
    mountType: 'filesystem',
    storeType: 'documents',
    includePatterns: ['*.md', '*.txt'],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    formerNames: [],
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
  };
}

async function put(relativePath: string, content: string): Promise<void> {
  const abs = path.join(root, relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf-8');
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-scan-'));
});

afterEach(async () => {
  await fs.chmod(path.join(root, 'locked'), 0o755).catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe('scanMountPoint — a folder that is not there', () => {
  it('refuses and leaves the index as it was', async () => {
    const index = makeIndex([
      { relativePath: 'a.md', content: 'A' },
      { relativePath: 'deep/b.md', content: 'B' },
    ]);

    const result = await scanMountPoint(store(path.join(root, 'unmounted-volume')));

    expect(result.filesDeleted).toBe(0);
    expect(result.unavailable).toContain('does not exist');
    expect(result.errors).toHaveLength(1);
    expect(index.repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled();
    expect(index.links).toHaveLength(2);
    expect(index.status).toEqual({ scan: 'error', error: expect.stringContaining('does not exist') });
  });

  it('refuses when the path is a file, not a folder', async () => {
    const index = makeIndex([{ relativePath: 'a.md', content: 'A' }]);
    await put('not-a-folder', 'x');

    const result = await scanMountPoint(store(path.join(root, 'not-a-folder')));

    expect(result.unavailable).toContain('not a directory');
    expect(index.links).toHaveLength(1);
  });

  it('still removes a file that is really gone from a folder that is there', async () => {
    const index = makeIndex([
      { relativePath: 'kept.md', content: 'kept' },
      { relativePath: 'gone.md', content: 'gone' },
    ]);
    await put('kept.md', 'kept');

    const result = await scanMountPoint(store(root));

    expect(result.unavailable).toBeUndefined();
    expect(result.filesDeleted).toBe(1);
    expect(index.links.map(l => l.relativePath)).toEqual(['kept.md']);
  });
});

describe('scanMountPoint — an entry that cannot be deleted (S1.P12)', () => {
  it('says so, and goes on to the other stale entries and to its end', async () => {
    const index = makeIndex(
      [
        { relativePath: 'stuck.md', content: 'stuck' },
        { relativePath: 'gone.md', content: 'gone' },
      ],
      folderRows(['old']),
    );
    index.repos.docMountFileLinks.deleteWithGC.mockRejectedValueOnce(new Error('database disk image is malformed'));

    const result = await scanMountPoint(store(root));

    expect(index.links.map(l => l.relativePath)).toEqual(['stuck.md']);
    expect(result.filesDeleted).toBe(1);
    expect(result.foldersPruned).toBe(1);
    expect(result.errors).toEqual([expect.stringMatching(/^stuck\.md: /)]);
    expect(index.repos.docMountPoints.updateLastScanned).toHaveBeenCalled();
    expect(index.status.scan).not.toBe('error');
  });
});

describe('scanMountPoint — a directory that cannot be read', () => {
  // Root reads everything; the permission bits mean nothing to it.
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  (asRoot ? it.skip : it)('keeps the files indexed beneath it and says so', async () => {
    const index = makeIndex([
      { relativePath: 'open.md', content: 'open' },
      { relativePath: path.join('locked', 'secret.md'), content: 'secret' },
    ]);
    await put('open.md', 'open');
    await put(path.join('locked', 'secret.md'), 'secret');
    await fs.chmod(path.join(root, 'locked'), 0o000);

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(0);
    expect(index.links.map(l => l.relativePath).sort()).toEqual([path.join('locked', 'secret.md'), 'open.md']);
    expect(result.errors).toEqual([expect.stringContaining('locked: directory could not be read')]);
  });
});

describe('scanMountPoint — a directory that has left the disk', () => {
  it('removes its folder rows, deepest first, and leaves the folders that are there', async () => {
    // `old` and `old/drafts` were renamed away in Finder; `kept` is still there.
    const index = makeIndex(
      [
        { relativePath: path.join('kept', 'a.md'), content: 'A', folderId: 'folder:kept' },
        { relativePath: path.join('old', 'drafts', 'b.md'), content: 'B', folderId: 'folder:old/drafts' },
      ],
      folderRows(['kept', 'old', 'old/drafts']),
    );
    await put(path.join('kept', 'a.md'), 'A');

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(1);
    expect(result.foldersPruned).toBe(2);
    expect(index.folders.map(f => f.path)).toEqual(['kept']);
    expect(index.repos.docMountFolders.delete.mock.calls.map(([id]) => id)).toEqual(['folder:old/drafts', 'folder:old']);
  });

  it('reports nothing pruned, and does not read the link list, when every folder is there', async () => {
    const index = makeIndex(
      [{ relativePath: path.join('kept', 'a.md'), content: 'A', folderId: 'folder:kept' }],
      folderRows(['kept']),
    );
    await put(path.join('kept', 'a.md'), 'A');

    const result = await scanMountPoint(store(root));

    expect(result.foldersPruned).toBeUndefined();
    expect(index.folders).toHaveLength(1);
    expect(index.repos.docMountFileLinks.findByMountPointId).not.toHaveBeenCalled();
  });

  it('keeps a row a file is still filed under, and the rows above it', async () => {
    // The file is on disk as `Lore/a.md`; its row was filed under a folder row
    // spelled `lore`, which a case-sensitive disk does not have.
    const index = makeIndex(
      [{ relativePath: path.join('present', 'a.md'), content: 'A', folderId: 'folder:gone/sub' }],
      folderRows(['gone', 'gone/sub', 'gone/empty']),
    );
    await put(path.join('present', 'a.md'), 'A');

    const result = await scanMountPoint(store(root));

    expect(result.foldersPruned).toBe(1);
    expect(index.folders.map(f => f.path).sort()).toEqual(['gone', 'gone/sub']);
  });

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  (asRoot ? it.skip : it)('keeps the rows beneath a directory it could not read', async () => {
    const index = makeIndex(
      [{ relativePath: path.join('locked', 'inner', 'secret.md'), content: 'secret', folderId: 'folder:locked/inner' }],
      folderRows(['locked', 'locked/inner', 'locked/emptied']),
    );
    await put(path.join('locked', 'inner', 'secret.md'), 'secret');
    await fs.chmod(path.join(root, 'locked'), 0o000);

    const result = await scanMountPoint(store(root));

    expect(result.foldersPruned).toBeUndefined();
    expect(index.folders).toHaveLength(3);
  });
});

describe('scanMountPoint — a file that arrives while the scan is running', () => {
  /** Run `change` after the walk and before the scan reads the index. */
  function betweenWalkAndListing(index: ReturnType<typeof makeIndex>, change: () => Promise<void>) {
    const { findByMountPointId } = index.repos.docMountFiles;
    const list = findByMountPointId.getMockImplementation()!;
    findByMountPointId.mockImplementationOnce(async () => {
      await change();
      return list();
    });
  }

  it('keeps the entry of a file written and indexed after the walk', async () => {
    const index = makeIndex([{ relativePath: 'old.md', content: 'old' }]);
    await put('old.md', 'old');
    const late = path.join('Letters', 'late.md');
    let lateId: string | undefined;
    betweenWalkAndListing(index, async () => {
      await put(late, 'just written');
      await processMountFile(store(root), path.join(root, late), late);
      lateId = index.links.find(l => l.relativePath === late)?.id;
    });

    const result = await scanMountPoint(store(root));

    expect(lateId).toBeDefined();
    expect(result.filesDeleted).toBe(0);
    expect(result.errors).toEqual([]);
    expect(index.links.map(l => l.id)).toContain(lateId);
    expect(index.chunksByLink.get(lateId!)).toBeGreaterThan(0);
  });

  it('keeps the entry of a file the store holds but does not convert', async () => {
    const index = makeIndex([]);
    const everything = { ...store(root), includePatterns: [] };
    betweenWalkAndListing(index, async () => {
      await put('map.png', 'pixels');
      await index.repos.docMountFileLinks.linkFilesystemFile({ relativePath: 'map.png', sha256: sha('pixels') });
    });

    const result = await scanMountPoint(everything);

    expect(result.filesDeleted).toBe(0);
    expect(index.links.map(l => l.relativePath)).toEqual(['map.png']);
  });

  it('removes a file that was indexed after the walk and has gone again', async () => {
    const index = makeIndex([]);
    betweenWalkAndListing(index, async () => {
      await put('brief.md', 'brief');
      await processMountFile(store(root), path.join(root, 'brief.md'), 'brief.md');
      await fs.rm(path.join(root, 'brief.md'));
    });

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(1);
    expect(index.links).toHaveLength(0);
  });

  it('waits for an indexer of the same path before it looks', async () => {
    // The entry's file is missing at the listing; an indexer already holds the
    // path and puts the file back before it lets go.
    const index = makeIndex([{ relativePath: 'swap.md', content: 'first' }]);
    const [link] = index.links;
    let indexer: Promise<void> | undefined;
    betweenWalkAndListing(index, async () => {
      indexer = withIndexPathLock('mp-1', 'swap.md', async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
        await put('swap.md', 'second');
      });
    });

    const result = await scanMountPoint(store(root));
    await indexer;

    expect(result.filesDeleted).toBe(0);
    expect(index.links.map(l => l.id)).toEqual([link.id]);
  });

  it('keeps the entry when the disk will not say whether the file is there', async () => {
    const index = makeIndex([{ relativePath: 'unsure.md', content: 'unsure' }]);
    const lstat = jest.spyOn(fs, 'lstat').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    try {
      const result = await scanMountPoint(store(root));

      expect(result.filesDeleted).toBe(0);
      expect(index.links).toHaveLength(1);
    } finally {
      lstat.mockRestore();
    }
  });

  it('keeps the entry when the whole store folder has gone since the walk', async () => {
    const index = makeIndex([{ relativePath: 'unwalked.md', content: 'unwalked' }]);
    betweenWalkAndListing(index, () => fs.rm(root, { recursive: true, force: true }));

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(0);
    expect(index.links).toHaveLength(1);
  });
});

describe('scanMountPoint — a file still on disk that the store no longer indexes', () => {
  it('removes a file its patterns no longer admit', async () => {
    const index = makeIndex([
      { relativePath: path.join('drafts', 'a.md'), content: 'A' },
      { relativePath: 'data.csv', content: 'C' },
      { relativePath: 'kept.md', content: 'K' },
    ]);
    await put(path.join('drafts', 'a.md'), 'A');
    await put('data.csv', 'C');
    await put('kept.md', 'K');

    const result = await scanMountPoint({ ...store(root), excludePatterns: ['drafts'] });

    expect(result.filesDeleted).toBe(2);
    expect(index.links.map(l => l.relativePath)).toEqual(['kept.md']);
  });

  it('removes a file whose path is now a symlink, or runs through one', async () => {
    const index = makeIndex([
      { relativePath: 'link.md', content: 'T' },
      { relativePath: path.join('linked', 'target.md'), content: 'T' },
      { relativePath: path.join('real', 'target.md'), content: 'T' },
    ]);
    await put(path.join('real', 'target.md'), 'T');
    await fs.symlink(path.join(root, 'real', 'target.md'), path.join(root, 'link.md'));
    await fs.symlink(path.join(root, 'real'), path.join(root, 'linked'));

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(2);
    expect(index.links.map(l => l.relativePath)).toEqual([path.join('real', 'target.md')]);
  });

  it('leaves one entry for a file the disk now spells another way', async () => {
    // Composed in the index, decomposed on disk. A disk that ignores
    // normalization still answers a stat for the composed spelling.
    const composed = 'caf\u00e9.md';
    const decomposed = 'cafe\u0301.md';
    const index = makeIndex([{ relativePath: composed, content: 'menu' }]);
    await put(decomposed, 'menu');

    await scanMountPoint(store(root));

    expect(index.links.map(l => l.relativePath)).toEqual([decomposed]);
  });
});

describe('scanMountPoint — a file re-cased on disk', () => {
  it('keeps the entry and its chunks, and takes the new spelling', async () => {
    const index = makeIndex([{ relativePath: 'notes.md', content: 'same words', chunks: 3 }]);
    const [link] = index.links;
    await put('Notes.md', 'same words');

    const result = await scanMountPoint(store(root));

    expect(result.filesDeleted).toBe(0);
    expect(result.filesNew).toBe(0);
    expect(index.repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled();
    expect(index.links).toHaveLength(1);
    expect(index.links[0]).toMatchObject({ id: link.id, relativePath: 'Notes.md', fileName: 'Notes.md' });
    expect(index.chunksByLink.get(link.id)).toBe(3);
    expect(index.repos.docMountChunks.replaceForLink).not.toHaveBeenCalled();
  });
});

describe('processMountFile — a file that no longer has any text', () => {
  it('retires the old chunks and records the new bytes', async () => {
    const index = makeIndex([{ relativePath: 'draft.md', content: 'A long first draft.', chunks: 4 }]);
    const [link] = index.links;
    await put('draft.md', '   \n');

    const outcome = await processMountFile(store(root), path.join(root, 'draft.md'), 'draft.md');

    expect(outcome).toEqual({ status: 'modified', chunksCreated: 0 });
    expect(index.chunksByLink.get(link.id)).toBe(0);
    expect(index.links[0]).toMatchObject({ id: link.id, sha256: sha('   \n'), chunkCount: 0 });

    // Having recorded the new bytes, the next pass has nothing to do.
    const again = await processMountFile(store(root), path.join(root, 'draft.md'), 'draft.md');
    expect(again).toEqual({ status: 'unchanged' });
  });

  it('still reports a never-indexed empty file as empty, and indexes nothing', async () => {
    const index = makeIndex([]);
    await put('blank.md', '');

    const outcome = await processMountFile(store(root), path.join(root, 'blank.md'), 'blank.md');

    expect(outcome).toEqual({ status: 'empty' });
    expect(index.links).toHaveLength(0);
  });
});

describe('scanMountPoint — the scan\'s claim on the store', () => {
  // The real driver: `better-sqlite3` is auto-mocked for unit tests.
  const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
  let db: { close(): void };

  beforeEach(() => {
    db = new Database(':memory:');
    jest.mocked(requireMountIndexDb).mockReturnValue(db as never);
  });
  afterEach(() => { db.close(); });

  /** An index over a real store row, already claimed by a scan. */
  async function claimed(files: Parameters<typeof makeIndex>[0]) {
    const index = makeIndex(files);
    const points = new DocMountPointsRepository();
    const { id: _id, createdAt: _c, updatedAt: _u, ...row } = store(root);
    const created = await points.create(row);
    Object.assign(index.repos, { docMountPoints: points });
    expect(await points.beginScan(created.id)).toBe(true);
    return { index, points, mountPoint: { ...created, scanStatus: 'scanning' as const } };
  }

  it('is not released by the recount after an outside edit (L180)', async () => {
    const { index, points, mountPoint } = await claimed([{ relativePath: 'a.md', content: 'A' }]);
    await put('a.md', 'A');
    await put('b.md', 'B');

    // The scan stops at b.md: its indexing lock is held.
    let release!: () => void;
    let held!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const taken = new Promise<void>((resolve) => { held = resolve; });
    const holding = withIndexPathLock(mountPoint.id, 'b.md', async () => { held(); await gate; });
    await taken;
    const scanning = scanMountPoint(mountPoint, { claimed: true });
    try {
      // What the folder watcher does after it indexed an edit made elsewhere.
      index.repos.docMountFiles.countByMountPointId.mockResolvedValue({ files: 7, bytes: 70, linkChunks: 3 });
      await updateMountPointTotals(mountPoint.id);

      const recounted = await points.findById(mountPoint.id);
      expect(recounted).toMatchObject({ scanStatus: 'scanning', fileCount: 7, chunkCount: 3, totalSizeBytes: 70 });
      expect(recounted?.lastScannedAt ?? null).toBeNull();
      expect(await points.beginScan(mountPoint.id)).toBe(false);
      expect(await points.beginConversion(mountPoint.id, 'converting')).toBe(false);
    } finally {
      release();
      await Promise.all([holding, scanning]);
    }

    // The scan's own end releases it.
    expect(await points.findById(mountPoint.id)).toMatchObject({ scanStatus: 'idle', lastScannedAt: expect.any(String) });
    expect(await points.beginScan(mountPoint.id)).toBe(true);
  });

  it('is released when the scan ends, even if the files could not be counted', async () => {
    const { index, points, mountPoint } = await claimed([{ relativePath: 'a.md', content: 'A' }]);
    await put('a.md', 'A');
    index.repos.docMountFiles.countByMountPointId.mockResolvedValue(null as never);

    await scanMountPoint(mountPoint, { claimed: true });

    expect(await points.findById(mountPoint.id)).toMatchObject({ scanStatus: 'idle', fileCount: 0, lastScannedAt: expect.any(String) });
    expect(await points.beginScan(mountPoint.id)).toBe(true);
  });

  it('is not disturbed by a recount for a store that was deleted', async () => {
    const { index } = await claimed([]);
    index.repos.docMountFiles.countByMountPointId.mockResolvedValue({ files: 0, bytes: 0, linkChunks: 0 });
    await expect(updateMountPointTotals('00000000-0000-4000-8000-000000000000')).resolves.toBeUndefined();
  });
});
