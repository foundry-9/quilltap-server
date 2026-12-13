/**
 * @jest-environment node
 *
 * What a scan may delete. A scan removes from the index whatever it did not
 * find on disk, so "did not find" has to mean "is not there" and nothing
 * else. Each case here is a way it used to mean something else:
 *
 *   - the store's folder is not reachable (an unmounted drive): the walk
 *     found nothing and the whole index was deleted;
 *   - one directory could not be read: its files were deleted;
 *   - a file was re-cased on disk (`notes.md` → `Notes.md`): the old spelling
 *     was "missing" and the file was deleted, chunks and embeddings with it;
 *   - a file lost all its text: its old chunks stayed in search for good.
 *
 * And one thing a scan never deleted that it should: the folder row of a
 * directory that has left the disk, which the browser went on listing.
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

import { getRepositories } from '@/lib/repositories/factory';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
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
      findByMountPointId: jest.fn(async () => folders.map(f => ({ ...f }))),
      delete: jest.fn(async (id: string) => {
        const i = folders.findIndex(f => f.id === id);
        if (i >= 0) folders.splice(i, 1);
        return i >= 0;
      }),
    },
    docMountFileLinks: {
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
