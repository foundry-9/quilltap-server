/**
 * `syncMountPoint` end to end: a real database-backed store (real SQLite, real
 * repositories, the real write chokepoints) and a real directory in a temp dir.
 *
 * The properties worth holding onto are the ones a planner test cannot reach:
 *
 *   - **A second run is a no-op.** This is the whole contract. If the appliers
 *     and the walks disagree about a single timestamp or a single trailing
 *     newline, the sync oscillates forever and nobody notices until it has
 *     been running nightly for a month.
 *   - **Bytes are preserved.** A `.png` pushed from disk stays a `.png` with
 *     the same sha — not the WebP a Scriptorium upload would make of it.
 *   - **The caption survives a byte update** (bug 155), and the chunks are
 *     touched only by the store's own reindex hook, never by the sync.
 *
 * Guards:
 *   - lib/mount-index/sync/index.ts, apply-store.ts, apply-disk.ts,
 *     walk-store.ts, walk-disk.ts
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { promises as fs, rmSync, symlinkSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';

function loadDriver(): any {
  try {
    return require(path.join(
      __dirname, '..', '..', '..', '..', '..',
      'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers'
    ));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(__dirname, '..', '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}
const Database = loadDriver();

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({
  reindexSingleFile: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/mount-index/link-groups', () => ({
  reindexLinkGroupSiblings: jest.fn().mockResolvedValue(0),
}));
jest.mock('@/lib/mount-index/character-vault', () => ({
  getArchivedCharacterVaultMountPointIds: jest.fn().mockResolvedValue([]),
}));

import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { syncMountPoint, SyncRefusedError } from '@/lib/mount-index/sync';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { SyncAction, SyncOptions } from '@/lib/mount-index/sync/types';

const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;
const reindexSingleFileMock = jest.requireMock('@/lib/doc-edit/reindex-file').reindexSingleFile as jest.Mock;
const archivedMock = jest.requireMock('@/lib/mount-index/character-vault')
  .getArchivedCharacterVaultMountPointIds as jest.Mock;

const MOUNT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const PNG = Buffer.from('\x89PNG\r\n\x1a\n and then some bytes that are not really a PNG');

let db: any;
let dir: string;
let links: DocMountFileLinksRepository;

function store(over: Partial<DocMountPoint> = {}): DocMountPoint {
  return {
    id: MOUNT_ID,
    name: 'Lore',
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: [],
    excludePatterns: ['node_modules'],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  } as DocMountPoint;
}

function options(over: Partial<SyncOptions> = {}): SyncOptions {
  return {
    targetPath: dir,
    dryRun: false,
    direction: 'both',
    prefer: 'newer',
    propagateDeletes: true,
    useManifest: true,
    ...over,
  };
}

const shaOf = (b: Buffer | string) =>
  createHash('sha256').update(typeof b === 'string' ? Buffer.from(b, 'utf-8') : b).digest('hex');

async function seedDoc(relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId: MOUNT_ID,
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

async function seedBlob(relativePath: string, data: Buffer, description?: string) {
  const { link } = await links.linkBlobContent({
    mountPointId: MOUNT_ID,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'blob',
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'image/png',
    storedMimeType: 'image/png',
    sha256: shaOf(data),
    data,
    ...(description !== undefined ? { description } : {}),
  });
  return link;
}

/** `kind side path` for each action. */
function shape(actions: SyncAction[]): string[] {
  return actions.map(a => `${a.kind} ${a.side ?? '—'} ${a.relativePath}`);
}

async function readDisk(relativePath: string): Promise<string> {
  return fs.readFile(path.join(dir, relativePath), 'utf-8');
}

async function writeDisk(relativePath: string, body: string | Buffer) {
  const absolute = path.join(dir, relativePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, body);
}

async function exists(relativePath: string): Promise<boolean> {
  return fs.stat(path.join(dir, relativePath)).then(() => true, () => false);
}

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  reindexSingleFileMock.mockClear();
  archivedMock.mockResolvedValue([]);

  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const repos = {
    docMountPoints: { findById: async () => store() }, // the writers' guard reads the store's own row
    docMountFileLinks: links,
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountChunks: new DocMountChunksRepository(),
  };
  getRepositoriesMock.mockReturnValue(repos);

  // Mint the tables.
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');

  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quilltap-sync-engine-'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

// ===========================================================================

describe('the first run materialises the store', () => {
  it('writes files, folders and sidecars, then reports what it did', async () => {
    await seedDoc('chapters/01.md', '# One\nThe first chapter.');
    await seedBlob('lore/harbour.png', PNG, 'A map of the harbour at dusk.');

    const report = await syncMountPoint(store(), options());

    expect(await readDisk('chapters/01.md')).toBe('# One\nThe first chapter.');
    expect(await fs.readFile(path.join(dir, 'lore/harbour.png'))).toEqual(PNG);
    expect((await readDisk('lore/harbour.png.description.md')).trim())
      .toBe('A map of the harbour at dusk.');
    expect(report.summary.created).toBeGreaterThanOrEqual(2);
    expect(report.summary.conflicts).toBe(0);
    expect(report.actions.every(a => a.outcome !== 'failed')).toBe(true);
  });

  it('carries the store’s mtime onto the file it writes', async () => {
    const link = await seedDoc('ch.md', 'body');
    await links.setLinkTimestamps(link.id, { lastModified: '2026-09-19T14:02:11.000Z' });

    await syncMountPoint(store(), options());

    const stat = await fs.stat(path.join(dir, 'ch.md'));
    expect(stat.mtime.toISOString()).toBe('2026-09-19T14:02:11.000Z');
  });

  it('creates an empty folder as a real directory', async () => {
    const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
    await ensureFolderPath(MOUNT_ID, 'lore/maps');

    await syncMountPoint(store(), options());

    expect((await fs.stat(path.join(dir, 'lore/maps'))).isDirectory()).toBe(true);
  });

  it('creates the target directory when it is not there yet', async () => {
    await seedDoc('ch.md', 'body');
    const nested = path.join(dir, 'deeper', 'still');

    await syncMountPoint(store(), options({ targetPath: nested }));

    expect(await fs.readFile(path.join(nested, 'ch.md'), 'utf-8')).toBe('body');
  });

  it('changes nothing under --dry-run, and writes no manifest', async () => {
    await seedDoc('ch.md', 'body');

    const report = await syncMountPoint(store(), options({ dryRun: true }));

    expect(report.actions.length).toBeGreaterThan(0);
    expect(await exists('ch.md')).toBe(false);
    expect(await exists('.quilltap-sync.json')).toBe(false);
  });

  it('does not even conjure the target directory under --dry-run', async () => {
    // An operator planning a sync against a path they mistyped should be left
    // with the mistyped path absent, not with an empty folder to clean up.
    await seedDoc('ch.md', 'body');
    const missing = path.join(dir, 'not-yet');

    const report = await syncMountPoint(store(), options({ targetPath: missing, dryRun: true }));

    await expect(fs.stat(missing)).rejects.toThrow();
    expect(shape(report.actions)).toEqual(['create disk ch.md']);
    expect(report.warnings.join(' ')).toContain('a real run would create it');
  });
});

describe('the second run has nothing to do', () => {
  it('converges after one pass over text, a binary, a caption and a folder', async () => {
    const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
    await seedDoc('chapters/01.md', '# One\nThe first chapter.');
    await seedDoc('chapters/02.md', '# Two');
    await seedBlob('lore/harbour.png', PNG, 'A map of the harbour at dusk.');
    await ensureFolderPath(MOUNT_ID, 'empty/shelf');

    await syncMountPoint(store(), options());
    const second = await syncMountPoint(store(), options());

    expect(shape(second.actions)).toEqual([]);
    expect(second.summary).toMatchObject({ created: 0, modified: 0, deleted: 0, touched: 0 });
  });

  it('converges over a file pushed the other way too', async () => {
    await writeDisk('notes/idea.md', 'An idea.\n');

    await syncMountPoint(store(), options());
    const second = await syncMountPoint(store(), options());

    expect(shape(second.actions)).toEqual([]);
  });

  it('settles again after an edit on each side, and stays settled', async () => {
    await seedDoc('from-store.md', 'one');
    await writeDisk('from-disk.md', 'two');
    await syncMountPoint(store(), options());

    await seedDoc('from-store.md', 'one, revised');
    await writeDisk('from-disk.md', 'two, revised');
    const second = await syncMountPoint(store(), options());
    expect(second.summary.modified).toBe(2);

    // Two more passes: the first proves the appliers and the walks agree, the
    // second proves nothing about that agreement decays.
    expect(shape(await syncMountPoint(store(), options()).then(r => r.actions))).toEqual([]);
    expect(shape(await syncMountPoint(store(), options()).then(r => r.actions))).toEqual([]);
  });

  it('settles after a caption edit', async () => {
    await seedBlob('harbour.png', PNG, 'the first caption');
    await syncMountPoint(store(), options());

    await writeDisk('harbour.png.description.md', 'a better caption\n');
    await syncMountPoint(store(), options());

    expect(shape(await syncMountPoint(store(), options()).then(r => r.actions))).toEqual([]);
  });
});

describe('edits converge in both directions', () => {
  it('pulls a disk edit into the store', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());

    await writeDisk('ch.md', 'edited on disk');
    await fs.utimes(path.join(dir, 'ch.md'), new Date(), new Date());

    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['modify store ch.md']);
    const link = await links.findByMountPointAndPath(MOUNT_ID, 'ch.md');
    expect(link?.sha256).toBe(shaOf('edited on disk'));
  });

  it('pushes a store edit out to disk', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());

    await seedDoc('ch.md', 'edited in the store');

    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['modify disk ch.md']);
    expect(await readDisk('ch.md')).toBe('edited in the store');
  });

  it('refuses when both sides were edited, and changes nothing', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());

    await seedDoc('ch.md', 'edited in the store');
    await writeDisk('ch.md', 'edited on disk');

    const report = await syncMountPoint(store(), options());

    expect(report.actions[0].kind).toBe('conflict');
    expect(report.summary.conflicts).toBe(1);
    expect(await readDisk('ch.md')).toBe('edited on disk');
    const link = await links.findByMountPointAndPath(MOUNT_ID, 'ch.md');
    expect(link?.sha256).toBe(shaOf('edited in the store'));
  });

  it('--prefer disk resolves that conflict', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    await seedDoc('ch.md', 'edited in the store');
    await writeDisk('ch.md', 'edited on disk');

    const report = await syncMountPoint(store(), options({ prefer: 'disk' }));

    expect(shape(report.actions)).toEqual(['modify store ch.md']);
    const link = await links.findByMountPointAndPath(MOUNT_ID, 'ch.md');
    expect(link?.sha256).toBe(shaOf('edited on disk'));
  });
});

/**
 * Every conflict the sync can report, run three times: it stays that conflict
 * and touches neither side until a person resolves it, and then it settles.
 */
describe('a conflict stays a conflict until a person resolves it', () => {
  const OLD = new Date('2020-01-01T00:00:00.000Z');
  const shaAt = async (relativePath: string) =>
    (await links.findByMountPointAndPath(MOUNT_ID, relativePath))?.sha256;
  const age = (relativePath: string) => fs.utimes(path.join(dir, relativePath), OLD, OLD);

  /** Run three times: each run reports `conflicts` alone, and `unchanged` holds after each. */
  async function stays(conflicts: string[], unchanged: () => Promise<void>, over: Partial<SyncOptions> = {}, storeOver: Partial<DocMountPoint> = {}) {
    for (let i = 0; i < 3; i++) {
      const report = await syncMountPoint(store(storeOver), options(over));
      expect(report.actions.filter(a => a.kind !== 'skip').map(a => `${a.kind} ${a.relativePath}`).sort()).toEqual(conflicts.map(p => `conflict ${p}`).sort());
      expect(report.summary).toMatchObject({ conflicts: conflicts.length, failed: 0 });
      await unchanged();
    }
  }
  const settles = async (over: Partial<SyncOptions> = {}) => {
    const report = await syncMountPoint(store(), options(over));
    expect(report.summary).toMatchObject({ conflicts: 0, failed: 0 });
    const next = await syncMountPoint(store(), options());
    expect(next.summary).toMatchObject({ created: 0, modified: 0, deleted: 0, described: 0, conflicts: 0, failed: 0 });
  };

  it.each(['store', 'disk'] as const)('both sides edited; --prefer %s settles it', async (prefer) => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    await seedDoc('ch.md', 'edited in the store');
    await writeDisk('ch.md', 'edited on disk');
    await age('ch.md');
    await stays(['ch.md'], async () => {
      expect(await readDisk('ch.md')).toBe('edited on disk');
      expect(await shaAt('ch.md')).toBe(shaOf('edited in the store'));
    });
    await settles({ prefer });
    expect(await readDisk('ch.md')).toBe(prefer === 'store' ? 'edited in the store' : 'edited on disk');
  });

  it('both sides edited: making them the same by hand settles it', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    await seedDoc('ch.md', 'edited in the store');
    await writeDisk('ch.md', 'edited on disk');
    await syncMountPoint(store(), options());
    await writeDisk('ch.md', 'edited in the store');
    await settles();
  });

  it('a one-way run that skips an edit does not forget the last agreement', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    await writeDisk('ch.md', 'edited on disk');
    await age('ch.md');
    await syncMountPoint(store(), options({ direction: 'to-disk' }));
    await seedDoc('ch.md', 'edited in the store');
    await stays(['ch.md'], async () => { expect(await readDisk('ch.md')).toBe('edited on disk'); });
  });

  it('edited in the store and deleted on disk, its folder too', async () => {
    await seedDoc('notes/ch.md', 'the original');
    const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
    await ensureFolderPath(MOUNT_ID, 'notes');
    await syncMountPoint(store(), options());
    await seedDoc('notes/ch.md', 'edited in the store');
    await fs.rm(path.join(dir, 'notes'), { recursive: true });
    const unchanged = async () => {
      expect(await exists('notes')).toBe(false);
      expect(await shaAt('notes/ch.md')).toBe(shaOf('edited in the store'));
    };
    await stays(['notes/ch.md'], unchanged);
    // The side that deleted it is never a reason to delete an edited file.
    await stays(['notes/ch.md'], unchanged, { prefer: 'disk' });
    await settles({ prefer: 'store' });
    expect(await readDisk('notes/ch.md')).toBe('edited in the store');
  });

  it('edited on disk and deleted in the store', async () => {
    const link = await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    await writeDisk('ch.md', 'edited on disk');
    await links.deleteWithGC(link.id);
    const unchanged = async () => {
      expect(await readDisk('ch.md')).toBe('edited on disk');
      expect(await shaAt('ch.md')).toBeUndefined();
    };
    await stays(['ch.md'], unchanged);
    await stays(['ch.md'], unchanged, { prefer: 'store' });
    await settles({ prefer: 'disk' });
    expect(await shaAt('ch.md')).toBe(shaOf('edited on disk'));
  });

  it('edited on one side and deleted on the other: deleting the edited copy settles it', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    const link = await seedDoc('ch.md', 'edited in the store');
    await fs.rm(path.join(dir, 'ch.md'));
    await syncMountPoint(store(), options());
    await links.deleteWithGC(link.id);
    await settles();
    expect(await exists('ch.md')).toBe(false);
  });

  it('a vault keystone deleted on disk; --prefer store puts it back', async () => {
    await seedDoc('identity.md', 'who she is');
    await syncMountPoint(store({ storeType: 'character' }), options());
    await fs.rm(path.join(dir, 'identity.md'));
    await stays(['identity.md'], async () => {
      expect(await exists('identity.md')).toBe(false);
      expect(await shaAt('identity.md')).toBe(shaOf('who she is'));
    }, {}, { storeType: 'character' });
    await syncMountPoint(store({ storeType: 'character' }), options({ prefer: 'store' }));
    expect(await readDisk('identity.md')).toBe('who she is');
  });

  it.each([['both edited', true], ['differing with one clock, on a first run', false]])('a caption %s', async (_label, both) => {
    await seedBlob('harbour.png', PNG, 'the first caption');
    if (both) await syncMountPoint(store(), options());
    const link = (await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png'))!;
    if (both) {
      const blob = await new DocMountBlobsRepository().findByFileId(link.fileId);
      await new DocMountBlobsRepository().updateDescription(blob!.id, 'the store caption', link.id);
    } else {
      await writeDisk('harbour.png', PNG);
    }
    await writeDisk('harbour.png.description.md', 'the disk caption');
    if (!both) {
      const at = new Date(link.descriptionUpdatedAt ?? link.lastModified);
      await fs.utimes(path.join(dir, 'harbour.png.description.md'), at, at);
      await fs.utimes(path.join(dir, 'harbour.png'), new Date(link.lastModified), new Date(link.lastModified));
    }
    const kept = both ? 'the store caption' : 'the first caption';
    for (let i = 0; i < 3; i++) {
      const report = await syncMountPoint(store(), options());
      expect(report.summary.conflicts).toBe(1);
      expect((await readDisk('harbour.png.description.md')).trim()).toBe('the disk caption');
      expect((await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png'))!.description).toBe(kept);
    }
    await settles({ prefer: 'disk' });
    expect((await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png'))!.description).toBe('the disk caption');
  });

  it('a one-way run that does not write a caption out does not take it for cleared later', async () => {
    await seedBlob('harbour.png', PNG, 'the caption');
    await writeDisk('harbour.png', PNG);
    await syncMountPoint(store(), options({ direction: 'to-store' }));
    await syncMountPoint(store(), options());
    expect((await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png'))!.description).toBe('the caption');
  });

  describe('two hard-linked paths', () => {
    beforeEach(async () => {
      const a = await seedDoc('a.md', 'the original');
      const b = await seedDoc('b.md', 'the original');
      await links.bindLinkGroup(a.id, b.id);
      await syncMountPoint(store(), options());
      expect((await syncMountPoint(store(), options())).actions).toEqual([]);
    });

    it('edited differently on disk; making them the same settles it', async () => {
      await writeDisk('a.md', 'one way');
      await writeDisk('b.md', 'the other way');
      await stays(['a.md', 'b.md'], async () => {
        expect(await readDisk('a.md')).toBe('one way');
        expect(await readDisk('b.md')).toBe('the other way');
        expect(await shaAt('a.md')).toBe(shaOf('the original'));
      });
      await writeDisk('b.md', 'one way');
      await settles();
      expect(await shaAt('a.md')).toBe(shaOf('one way'));
      expect(await shaAt('b.md')).toBe(shaOf('one way'));
    });

    it('a conflict at one path is not written over when the other is edited', async () => {
      await seedDoc('b.md', 'edited in the store'); // both paths, in the store
      await writeDisk('b.md', 'edited on disk');
      await syncMountPoint(store(), options()); // a.md takes the store's text; b.md is a conflict
      await writeDisk('a.md', 'edited again on disk');
      const report = await syncMountPoint(store(), options());
      expect(report.actions.find(x => x.relativePath === 'b.md')!.kind).toBe('conflict');
      expect(await readDisk('b.md')).toBe('edited on disk');
    });
  });

  it('a folder in the store where the disk has a file: nothing beneath it is touched', async () => {
    await seedDoc('maps/coast.md', 'the coast');
    const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
    await ensureFolderPath(MOUNT_ID, 'maps');
    await syncMountPoint(store(), options());
    await fs.rm(path.join(dir, 'maps'), { recursive: true });
    await writeDisk('maps', 'now a file');
    await stays(['maps'], async () => {
      expect(await readDisk('maps')).toBe('now a file');
      expect(await shaAt('maps/coast.md')).toBe(shaOf('the coast'));
    });
    await fs.rm(path.join(dir, 'maps'));
    await settles();
    expect(await readDisk('maps/coast.md')).toBe('the coast');
  });

  it('a store document whose own name is a description file’s', async () => {
    await seedDoc('notes.md.description.md', 'an odd name');
    await stays(['notes.md.description.md'], async () => {
      expect(await exists('notes.md.description.md')).toBe(false);
      expect(await shaAt('notes.md.description.md')).toBe(shaOf('an odd name'));
    });
  });
});

describe('deletions', () => {
  it('propagates a disk deletion into the store, but only once the base proves it', async () => {
    await seedDoc('gone.md', 'body');
    await syncMountPoint(store(), options());
    await fs.rm(path.join(dir, 'gone.md'));

    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['delete store gone.md']);
    expect(await links.findByMountPointAndPath(MOUNT_ID, 'gone.md')).toBeNull();
  });

  it('propagates a store deletion out to disk', async () => {
    const link = await seedDoc('gone.md', 'body');
    await syncMountPoint(store(), options());
    await links.deleteWithGC(link.id);

    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['delete disk gone.md']);
    expect(await exists('gone.md')).toBe(false);
  });

  it('--no-delete keeps both sides intact', async () => {
    await seedDoc('gone.md', 'body');
    await syncMountPoint(store(), options());
    await fs.rm(path.join(dir, 'gone.md'));

    const report = await syncMountPoint(store(), options({ propagateDeletes: false }));

    expect(report.actions[0].kind).toBe('skip');
    expect(await links.findByMountPointAndPath(MOUNT_ID, 'gone.md')).not.toBeNull();
  });

  describe('one a run did not carry over is remembered, and a later run carries it', () => {
    const inStore = async (relativePath: string) => (await links.findByMountPointAndPath(MOUNT_ID, relativePath)) !== null;
    const run = async (over: Partial<SyncOptions> = {}) => shape((await syncMountPoint(store(), options(over))).actions);

    it('--no-delete, deleted on disk', async () => {
      await seedDoc('gone.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'gone.md'));

      for (let i = 0; i < 2; i++) {
        expect(await run({ propagateDeletes: false })).toEqual(['skip — gone.md']);
        expect(await inStore('gone.md')).toBe(true);
        expect(await exists('gone.md')).toBe(false);
      }

      expect(await run()).toEqual(['delete store gone.md']);
      expect(await inStore('gone.md')).toBe(false);
      expect(await exists('gone.md')).toBe(false);
      expect(await run()).toEqual([]);
    });

    it('--no-delete, deleted in the store', async () => {
      const link = await seedDoc('gone.md', 'body');
      await run();
      await links.deleteWithGC(link.id);

      for (let i = 0; i < 2; i++) {
        expect(await run({ propagateDeletes: false })).toEqual(['skip — gone.md']);
        expect(await exists('gone.md')).toBe(true);
        expect(await inStore('gone.md')).toBe(false);
      }

      expect(await run()).toEqual(['delete disk gone.md']);
      expect(await exists('gone.md')).toBe(false);
      expect(await run()).toEqual([]);
    });

    it('--no-delete, a folder and the file in it', async () => {
      const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
      await ensureFolderPath(MOUNT_ID, 'drafts');
      await seedDoc('drafts/old.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'drafts'), { recursive: true });

      expect(await run({ propagateDeletes: false })).toEqual(['skip — drafts', 'skip — drafts/old.md']);
      expect(await run()).toEqual(['delete store drafts/old.md', 'rmdir store drafts']);
      expect(await exists('drafts')).toBe(false);
      expect(await run()).toEqual([]);
    });

    it('--direction', async () => {
      await seedDoc('gone.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'gone.md'));

      expect(await run({ direction: 'to-disk' })).toEqual(['skip — gone.md']);
      expect(await run()).toEqual(['delete store gone.md']);
      expect(await exists('gone.md')).toBe(false);
    });

    it('--direction, a folder with a new file in it: nothing fails, however often it runs', async () => {
      const { ensureFolderPath } = await import('@/lib/mount-index/folder-paths');
      await ensureFolderPath(MOUNT_ID, 'drafts');
      await run();
      const { deleteDatabaseFolder } = await import('@/lib/mount-index/database-store');
      await deleteDatabaseFolder(MOUNT_ID, 'drafts');
      await writeDisk('drafts/new.md', 'body');

      for (let i = 0; i < 2; i++) {
        const report = await syncMountPoint(store(), options({ direction: 'to-disk' }));
        expect(report.summary.failed).toBe(0);
        expect(await readDisk('drafts/new.md')).toBe('body');
      }

      await run();
      expect(await inStore('drafts/new.md')).toBe(true);
      expect(await run()).toEqual([]);
    });

    it('a deletion that failed', async () => {
      await seedDoc('gone.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'gone.md'));
      const failing = jest.spyOn(links, 'deleteWithGC').mockRejectedValueOnce(new Error('the store is busy'));
      const report = await syncMountPoint(store(), options());
      failing.mockRestore();
      expect(report.summary.failed).toBe(1);

      expect(await run()).toEqual(['delete store gone.md']);
      expect(await inStore('gone.md')).toBe(false);
    });

    it('but an edit to the copy that is left makes it a conflict, not a deletion', async () => {
      await seedDoc('gone.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'gone.md'));
      await run({ propagateDeletes: false });
      await seedDoc('gone.md', 'body, revised');

      expect(await run()).toEqual(['conflict — gone.md']);
      expect(await inStore('gone.md')).toBe(true);
    });

    it('and copying it back by hand forgets the deletion', async () => {
      await seedDoc('gone.md', 'body');
      await run();
      await fs.rm(path.join(dir, 'gone.md'));
      await run({ propagateDeletes: false });
      await writeDisk('gone.md', 'body');

      await run();
      expect(await inStore('gone.md')).toBe(true);
      expect(await readDisk('gone.md')).toBe('body');
    });
  });

  it('takes a binary’s sidecar with it', async () => {
    await seedBlob('harbour.png', PNG, 'A caption.');
    await syncMountPoint(store(), options());
    expect(await exists('harbour.png.description.md')).toBe(true);

    const link = await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png');
    await links.deleteWithGC(link!.id);
    await syncMountPoint(store(), options());

    expect(await exists('harbour.png')).toBe(false);
    expect(await exists('harbour.png.description.md')).toBe(false);
  });
});

// ===========================================================================

/**
 * The plan is made from one walk of each side, and a run over many files takes
 * a while. What a person or a program saves in between is nobody's to undo.
 */
describe('what changes while the run is under way is kept', () => {
  /** Change the disk after both walks and the plan, before anything is applied. */
  function onDiskOncePlanned(edit: () => void): void {
    let done = false;
    jest.spyOn(logger, 'debug').mockImplementation((message: string) => {
      if (message !== '[Sync] Planned' || done) return;
      done = true;
      edit();
    });
  }

  /** Change the store straight after its walk, which still answers what it read. */
  function inStoreOnceWalked(edit: () => Promise<unknown>): void {
    const read = links.findByMountPointId.bind(links);
    jest.spyOn(links, 'findByMountPointId').mockImplementationOnce(async (id: string) => {
      const rows = await read(id);
      await edit();
      return rows;
    });
  }

  const at = (relativePath: string) => path.join(dir, relativePath);
  const linkAt = (relativePath: string) => links.findByMountPointAndPath(MOUNT_ID, relativePath);
  const run = (over: Partial<SyncOptions> = {}) => syncMountPoint(store(), options(over));
  const failures = (actions: SyncAction[]) =>
    actions.filter(a => a.outcome === 'failed').map(a => `${a.kind} ${a.side} ${a.relativePath}`);
  const caption = async (relativePath: string, text: string) => {
    const { getRepositories } = await import('@/lib/repositories/factory');
    const link = await linkAt(relativePath);
    const blob = await getRepositories().docMountBlobs.findByFileId(link!.fileId);
    await getRepositories().docMountBlobs.updateDescription(blob!.id, text, link!.id);
  };

  describe('a deletion carried to the other side', () => {
    it('deleted on disk, saved in the store meanwhile', async () => {
      await seedDoc('tide.md', 'low');
      await run();
      await fs.rm(at('tide.md'));
      inStoreOnceWalked(() => seedDoc('tide.md', 'high, written during the run'));

      const report = await run();

      expect((await linkAt('tide.md'))?.sha256).toBe(shaOf('high, written during the run'));
      expect(failures(report.actions)).toEqual(['delete store tide.md']);
      expect(report.actions[0].error).toContain('tide.md changed in the store while the sync was running');
      expect(shape((await run()).actions)).toEqual(['conflict — tide.md']);
    });

    it('deleted on disk, renamed in the store meanwhile', async () => {
      await seedDoc('tide.md', 'low');
      await run();
      await fs.rm(at('tide.md'));
      inStoreOnceWalked(async () => links.moveLink(
        (await linkAt('tide.md'))!.id, { mountPointId: MOUNT_ID, relativePath: 'tides/spring.md', fileName: 'spring.md', folderId: null },
      ));

      await run();

      expect((await linkAt('tides/spring.md'))?.sha256).toBe(shaOf('low'));
    });

    it('deleted on disk, captioned in the store meanwhile', async () => {
      await seedBlob('harbour.png', PNG, 'the first caption');
      await run();
      await fs.rm(at('harbour.png'));
      await fs.rm(at('harbour.png.description.md'));
      inStoreOnceWalked(() => caption('harbour.png', 'a caption written during the run'));

      const report = await run();

      expect((await linkAt('harbour.png'))?.description).toBe('a caption written during the run');
      expect(failures(report.actions)).toEqual(['delete store harbour.png']);
      // Deletions go by content alone, so the next run carries this one (help/cli-sync.md).
      expect(shape((await run()).actions)).toEqual(['delete store harbour.png']);
    });

    it('deleted in the store, saved on disk meanwhile', async () => {
      const link = await seedDoc('tide.md', 'low');
      await run();
      await links.deleteWithGC(link.id);
      onDiskOncePlanned(() => writeFileSync(at('tide.md'), 'high, written during the run'));

      const report = await run();

      expect(await readDisk('tide.md')).toBe('high, written during the run');
      expect(failures(report.actions)).toEqual(['delete disk tide.md']);
      expect(report.actions[0].error).toContain('tide.md changed on disk while the sync was running');
      expect(shape((await run()).actions)).toEqual(['conflict — tide.md']);
    });

    it('deleted in the store, its description file edited on disk meanwhile: both files stay', async () => {
      const link = await seedBlob('harbour.png', PNG, 'the first caption');
      await run();
      await links.deleteWithGC(link.id);
      onDiskOncePlanned(() => writeFileSync(at('harbour.png.description.md'), 'written during the run\n'));

      const report = await run();

      expect(await readDisk('harbour.png.description.md')).toBe('written during the run\n');
      expect(await exists('harbour.png')).toBe(true);
      expect(failures(report.actions)).toEqual(['delete disk harbour.png']);
    });
  });

  describe('a copy to disk', () => {
    it('a file saved on disk meanwhile is not written over', async () => {
      await seedDoc('tide.md', 'low');
      await run();
      await seedDoc('tide.md', 'high');
      onDiskOncePlanned(() => writeFileSync(at('tide.md'), 'neap, written during the run'));

      const report = await run();

      expect(await readDisk('tide.md')).toBe('neap, written during the run');
      expect(failures(report.actions)).toEqual(['modify disk tide.md']);
      expect(shape((await run()).actions)).toEqual(['conflict — tide.md']);
      expect((await linkAt('tide.md'))?.sha256).toBe(shaOf('high'));
      // Nothing of the refused write is left beside the file.
      expect((await fs.readdir(dir)).sort()).toEqual(['.quilltap-sync.json', 'tide.md']);
    });

    it('a file that arrives where one was to be made is not written over', async () => {
      await seedDoc('tide.md', 'low');
      onDiskOncePlanned(() => writeFileSync(at('tide.md'), 'made during the run'));

      const report = await run();

      expect(await readDisk('tide.md')).toBe('made during the run');
      expect(failures(report.actions)).toEqual(['create disk tide.md']);
    });

    it('nor is a symbolic link that leads nowhere', async () => {
      await seedDoc('tide.md', 'low');
      onDiskOncePlanned(() => symlinkSync('nowhere.md', at('tide.md')));

      const report = await run();

      expect(await fs.readlink(at('tide.md'))).toBe('nowhere.md');
      expect(failures(report.actions)).toEqual(['create disk tide.md']);
    });

    it('a file already saved with the same text is no refusal', async () => {
      await seedDoc('tide.md', 'low');
      onDiskOncePlanned(() => writeFileSync(at('tide.md'), 'low'));

      expect(failures((await run()).actions)).toEqual([]);
      expect((await run()).actions).toEqual([]);
    });
  });

  describe('a caption', () => {
    beforeEach(async () => {
      await seedBlob('harbour.png', PNG, 'the first caption');
      await run();
    });

    it('a description file edited meanwhile is not written over', async () => {
      await caption('harbour.png', 'from the store');
      onDiskOncePlanned(() => writeFileSync(at('harbour.png.description.md'), 'written during the run\n'));

      const report = await run();

      expect(await readDisk('harbour.png.description.md')).toBe('written during the run\n');
      expect(failures(report.actions)).toEqual(['describe disk harbour.png']);
      expect(shape((await run()).actions)).toEqual(['conflict — harbour.png']);
    });

    it('nor is it removed because the store’s caption was cleared', async () => {
      await caption('harbour.png', '');
      onDiskOncePlanned(() => writeFileSync(at('harbour.png.description.md'), 'written during the run\n'));

      const report = await run();

      expect(await readDisk('harbour.png.description.md')).toBe('written during the run\n');
      expect(failures(report.actions)).toEqual(['describe disk harbour.png']);
    });

    it('a caption written in the store meanwhile is not replaced', async () => {
      await writeDisk('harbour.png.description.md', 'from the disk\n');
      inStoreOnceWalked(() => caption('harbour.png', 'written during the run'));

      const report = await run();

      expect((await linkAt('harbour.png'))?.description).toBe('written during the run');
      expect(failures(report.actions)).toEqual(['describe store harbour.png']);
      expect(shape((await run()).actions)).toEqual(['conflict — harbour.png']);
    });
  });

  describe('a change of the time alone', () => {
    const LONG_AGO = new Date('2020-01-01T00:00:00.000Z');

    it('is not stamped on a file saved on disk meanwhile', async () => {
      const link = await seedDoc('tide.md', 'low');
      await links.setLinkTimestamps(link.id, { lastModified: LONG_AGO.toISOString() });
      await run();
      await fs.utimes(at('tide.md'), new Date('2019-01-01T00:00:00.000Z'), new Date('2019-01-01T00:00:00.000Z'));
      onDiskOncePlanned(() => writeFileSync(at('tide.md'), 'written during the run'));

      const report = await run();

      expect(failures(report.actions)).toEqual(['touch disk tide.md']);
      expect((await fs.stat(at('tide.md'))).mtime.getTime()).toBeGreaterThan(LONG_AGO.getTime());
    });

    it('nor on one saved in the store', async () => {
      const link = await seedDoc('tide.md', 'low');
      await links.setLinkTimestamps(link.id, { lastModified: '2019-01-01T00:00:00.000Z' });
      await run();
      await fs.utimes(at('tide.md'), LONG_AGO, LONG_AGO);
      inStoreOnceWalked(() => seedDoc('tide.md', 'written during the run'));

      const report = await run();

      expect(failures(report.actions)).toEqual(['touch store tide.md']);
      expect(new Date((await linkAt('tide.md'))!.lastModified).getTime()).toBeGreaterThan(LONG_AGO.getTime());
    });
  });

  describe('and what the run itself changed, or saw and left, is no such change', () => {
    it('one hard-linked path is edited on disk, and the other deleted there', async () => {
      const a = await seedDoc('a.md', 'the original');
      const b = await seedDoc('b.md', 'the original');
      await links.bindLinkGroup(a.id, b.id);
      await run();
      await writeDisk('a.md', 'revised');
      await fs.rm(at('b.md'));

      const report = await run();

      expect(failures(report.actions)).toEqual([]);
      expect((await linkAt('a.md'))?.sha256).toBe(shaOf('revised'));
      expect(await linkAt('b.md')).toBeNull();
      expect((await run()).actions).toEqual([]);
    });

    it('one hard-linked path is edited on disk, and the time of the other is changed there', async () => {
      const a = await seedDoc('a.md', 'the original');
      const b = await seedDoc('b.md', 'the original');
      await links.bindLinkGroup(a.id, b.id);
      await run();
      await writeDisk('a.md', 'revised');
      const later = new Date(Date.now() + 60_000);
      await fs.utimes(at('b.md'), later, later);

      expect(failures((await run()).actions)).toEqual([]);
      expect(await readDisk('b.md')).toBe('revised');
    });

    it('a file deleted already on both sides', async () => {
      const link = await seedDoc('tide.md', 'low');
      await run();
      await links.deleteWithGC(link.id);
      onDiskOncePlanned(() => rmSync(at('tide.md')));

      expect(failures((await run()).actions)).toEqual([]);
    });

    it('a description file left without its picture gives way when the picture comes back', async () => {
      await seedBlob('harbour.png', PNG, 'the caption');
      await run();
      await fs.rm(at('harbour.png'));
      await writeDisk('harbour.png.description.md', 'left behind\n');

      const report = await run({ useManifest: false });

      expect(failures(report.actions)).toEqual([]);
      expect(await readDisk('harbour.png.description.md')).toBe('the caption\n');
    });

    it('a description file that could not be read stays when its picture is deleted', async () => {
      const link = await seedBlob('harbour.png', PNG, 'the caption');
      await run();
      await links.deleteWithGC(link.id);
      const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      await writeDisk('harbour.png.description.md', latin1);

      const report = await run();

      expect(report.actions.find(a => a.kind === 'delete')?.outcome).toBe('applied');
      expect(await exists('harbour.png')).toBe(false);
      expect(await fs.readFile(at('harbour.png.description.md'))).toEqual(latin1);
    });
  });
});

describe('what could not be read is never a deletion', () => {
  const LATIN = Buffer.from('cr\xe8me br\xfbl\xe9e\n', 'latin1');
  const held = async (relativePath: string) => (await links.findByMountPointAndPath(MOUNT_ID, relativePath)) !== null;
  const failed = (actions: SyncAction[]) => actions.filter(a => a.outcome === 'failed').map(a => a.relativePath);

  beforeEach(async () => {
    await seedDoc('letter.md', 'a letter');
    await seedDoc('maps/coast.md', 'the coast');
    await seedBlob('harbour.png', PNG, 'A map of the harbour.');
    await syncMountPoint(store(), options());
    expect(await exists('letter.md')).toBe(true);
  });

  it('keeps the store’s copy of a file re-saved in another encoding, and says so', async () => {
    await writeDisk('letter.md', LATIN);

    const report = await syncMountPoint(store(), options());

    expect(await held('letter.md')).toBe(true);
    expect(await fs.readFile(path.join(dir, 'letter.md'))).toEqual(LATIN);
    expect(failed(report.actions)).toEqual(['letter.md']);
    expect(report.actions[0].error).toMatch(/not valid UTF-8.*left as it is on both sides/);
    expect(report.summary).toMatchObject({ deleted: 0, failed: 1 });
  });

  it('remembers the last agreement, so the file converted to UTF-8 is an edit and not a clash', async () => {
    await writeDisk('letter.md', LATIN);
    await syncMountPoint(store(), options());
    await writeDisk('letter.md', 'crème brûlée\n');
    await fs.utimes(path.join(dir, 'letter.md'), new Date(0), new Date(0)); // older than the store's copy

    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['modify store letter.md']);
  });

  it('never writes over an unreadable file on a first run', async () => {
    await writeDisk('letter.md', LATIN);
    await syncMountPoint(store(), options({ useManifest: false }));
    expect(await fs.readFile(path.join(dir, 'letter.md'))).toEqual(LATIN);
  });

  it('leaves a caption alone when its sidecar is not valid UTF-8', async () => {
    await writeDisk('harbour.png.description.md', LATIN);
    const report = await syncMountPoint(store(), options());
    expect((await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png'))!.description).toBe('A map of the harbour.');
    expect(failed(report.actions)).toEqual(['harbour.png.description.md']);
  });

  it('keeps a document whose file on disk became a symbolic link, or is now excluded', async () => {
    await fs.rm(path.join(dir, 'letter.md'));
    await fs.symlink(path.join(dir, 'maps/coast.md'), path.join(dir, 'letter.md'));
    const report = await syncMountPoint(store({ excludePatterns: ['coast.md', 'maps'] }), options());
    expect(report.summary.deleted).toBe(0);
    expect(await held('letter.md')).toBe(true);
    expect(await held('maps/coast.md')).toBe(true);
  });

  // Permissions do not bind root, and Windows has none of these.
  const withoutPermissions = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

  withoutPermissions.each([['a file', 'letter.md', 0o000], ['a folder', 'maps', 0o000]])(
    'keeps what the store has under %s that cannot be opened', async (_label, relativePath, mode) => {
      const absolute = path.join(dir, relativePath);
      const before = (await fs.stat(absolute)).mode;
      await fs.chmod(absolute, mode);
      let report;
      try { report = await syncMountPoint(store(), options()); } finally { await fs.chmod(absolute, before); }
      expect(report.summary.deleted).toBe(0);
      expect(failed(report.actions)).toEqual([relativePath]);
      expect(await held('letter.md')).toBe(true);
      expect(await held('maps/coast.md')).toBe(true);
      expect(shape((await syncMountPoint(store(), options())).actions)).toEqual([]);
    });

  withoutPermissions('refuses to run at all when the target cannot be listed', async () => {
    await fs.chmod(dir, 0o300);
    try {
      await expect(syncMountPoint(store(), options())).rejects.toMatchObject({ code: 'TARGET_UNREADABLE' });
    } finally {
      await fs.chmod(dir, 0o755);
    }
    expect(await held('letter.md')).toBe(true);
  });

  it('deletes nothing on disk when the store’s own list could not be read', async () => {
    jest.spyOn(links, 'findByMountPointId').mockResolvedValue([]); // what the read answers on an error
    await expect(syncMountPoint(store(), options())).rejects.toThrow(/could be read from the index/);
    expect(await exists('letter.md')).toBe(true);
  });
});

describe('bytes and captions', () => {
  it('stores a .png as a .png, byte for byte — no WebP transcode', async () => {
    await writeDisk('pushed.png', PNG);

    await syncMountPoint(store(), options());

    const link = await links.findByMountPointAndPath(MOUNT_ID, 'pushed.png');
    expect(link).not.toBeNull();
    expect(link!.relativePath).toBe('pushed.png');
    expect(link!.sha256).toBe(shaOf(PNG));
    const stored = await new DocMountBlobsRepository().readDataByFileId(link!.fileId);
    expect(stored).toEqual(PNG);
  });

  it('a caption set in the store survives a byte edit pushed from disk (bug 155)', async () => {
    await writeDisk('harbour.png', PNG);
    await syncMountPoint(store(), options());

    const link = await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png');
    const blobs = new DocMountBlobsRepository();
    const blob = await blobs.findByFileId(link!.fileId);
    await blobs.updateDescription(blob!.id, 'A map of the harbour.', link!.id);
    await syncMountPoint(store(), options());      // sidecar lands on disk

    const revised = Buffer.concat([PNG, Buffer.from(' — revised')]);
    await writeDisk('harbour.png', revised);
    await syncMountPoint(store(), options());

    const after = await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png');
    expect(after!.sha256).toBe(shaOf(revised));
    expect(after!.description).toBe('A map of the harbour.');
  });

  it('pulls an edited sidecar back into the store', async () => {
    await seedBlob('harbour.png', PNG, 'the first caption');
    await syncMountPoint(store(), options());

    await writeDisk('harbour.png.description.md', 'a better caption\n');
    const report = await syncMountPoint(store(), options());

    expect(shape(report.actions)).toEqual(['describe store harbour.png']);
    const after = await links.findByMountPointAndPath(MOUNT_ID, 'harbour.png');
    expect(after!.description).toBe('a better caption');
  });

  it('reports a store file that uses the reserved sidecar suffix', async () => {
    await seedDoc('notes.md.description.md', 'a document with an unfortunate name');

    const report = await syncMountPoint(store(), options({ dryRun: true }));

    expect(report.actions[0].kind).toBe('conflict');
    expect(report.actions[0].reason).toContain('reserved name');
  });
});

describe('what the sync will not touch', () => {
  it('never reads, writes or deletes a dotfile on disk', async () => {
    await writeDisk('.hidden.md', 'invisible');
    await writeDisk('.config/settings.json', '{}');

    await syncMountPoint(store(), options());

    expect(await links.findByMountPointAndPath(MOUNT_ID, '.hidden.md')).toBeNull();
    expect(await exists('.hidden.md')).toBe(true);           // still there
  });

  it('never materialises a dot-path from the store', async () => {
    await seedDoc('.secret/notes.md', 'invisible');

    const report = await syncMountPoint(store(), options());

    expect(await exists('.secret')).toBe(false);
    expect(shape(report.actions)).toEqual([]);
    expect(await links.findByMountPointAndPath(MOUNT_ID, '.secret/notes.md')).not.toBeNull();
  });

  it('honours the store’s own exclude patterns on the disk walk', async () => {
    await writeDisk('node_modules/thing.md', 'not ours');

    await syncMountPoint(store(), options());

    expect(await links.findByMountPointAndPath(MOUNT_ID, 'node_modules/thing.md')).toBeNull();
  });

  it('never touches a chunk row itself — only the store’s own reindex hook does', async () => {
    await seedDoc('ch.md', 'the original');
    await syncMountPoint(store(), options());
    reindexSingleFileMock.mockClear();

    await writeDisk('ch.md', 'edited on disk');
    await syncMountPoint(store(), options());

    // The chunking happened, and it happened through the shared hook.
    expect(reindexSingleFileMock).toHaveBeenCalledWith(MOUNT_ID, 'ch.md', '');
  });
});

describe('refusals', () => {
  it('refuses a filesystem store and points at its own base path', async () => {
    await expect(
      syncMountPoint(store({ mountType: 'filesystem', basePath: '/srv/notes' }), options())
    ).rejects.toThrow(/already IS a directory/);
  });

  it('refuses an archived character’s vault', async () => {
    archivedMock.mockResolvedValue([MOUNT_ID]);
    await expect(
      syncMountPoint(store({ storeType: 'character' }), options())
    ).rejects.toThrow(SyncRefusedError);
  });

  it('refuses while a conversion is in flight', async () => {
    await expect(
      syncMountPoint(store({ conversionStatus: 'converting' }), options())
    ).rejects.toThrow(/being converted to a database-backed store/);
  });

  it('refuses while the store is being scanned', async () => {
    await expect(
      syncMountPoint(store({ scanStatus: 'scanning' }), options())
    ).rejects.toThrow(/being scanned/);
  });

  it('refuses a manifest that belongs to another store', async () => {
    await seedDoc('ch.md', 'body');
    await syncMountPoint(store(), options());
    const manifestPath = path.join(dir, '.quilltap-sync.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
    manifest.storeId = 'ffffffff-0000-0000-0000-000000000000';
    await fs.writeFile(manifestPath, JSON.stringify(manifest));

    await expect(syncMountPoint(store(), options())).rejects.toThrow(/belongs to store/);
  });

  it('--no-manifest ignores one that would otherwise be refused', async () => {
    await seedDoc('ch.md', 'body');
    await syncMountPoint(store(), options());
    const manifestPath = path.join(dir, '.quilltap-sync.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
    manifest.storeId = 'ffffffff-0000-0000-0000-000000000000';
    await fs.writeFile(manifestPath, JSON.stringify(manifest));

    const report = await syncMountPoint(store(), options({ useManifest: false }));
    expect(report.summary.conflicts).toBe(0);
  });
});

/**
 * The store compares names by ASCII letters alone, so `Café.md` and `CAFÉ.md`
 * are two files in it. The sync, like most disks, takes them for one (L165).
 */
describe('names that differ only in the case of an accented letter', () => {
  const run = (over: Partial<SyncOptions> = {}) => syncMountPoint(store(), options(over));
  const inStore = async () => (await links.findByMountPointId(MOUNT_ID)).map(l => l.relativePath).sort();
  const onDisk = async () => (await fs.readdir(dir, { recursive: true })).filter(n => !n.startsWith('.')).sort();
  const conflicts = (actions: SyncAction[]) => actions.filter(a => a.kind === 'conflict').map(a => a.relativePath);

  it('two files in the store: the run says so and copies neither, until one is renamed', async () => {
    await seedDoc('Café.md', 'the menu');
    const second = await seedDoc('CAFÉ.md', 'the ledger');
    await seedDoc('tea.md', 'tea');

    for (let i = 0; i < 2; i++) {
      const report = await run();
      expect(report.summary).toMatchObject({ conflicts: 1, failed: 0 });
      expect(report.actions.find(a => a.kind === 'conflict')).toMatchObject({
        relativePath: expect.stringMatching(/^caf\u00e9\.md$/i), reason: expect.stringMatching(/caf\u00e9\.md/i),
      });
      expect(await onDisk()).toEqual(['tea.md']);
      expect(await inStore()).toHaveLength(3);
    }

    await links.moveLink(second.id, { mountPointId: MOUNT_ID, relativePath: 'ledger.md', fileName: 'ledger.md', folderId: null });
    expect((await run()).summary).toMatchObject({ created: 2, conflicts: 0, failed: 0 });
    expect([await readDisk('Café.md'), await readDisk('ledger.md')]).toEqual(['the menu', 'the ledger']);
    expect((await run()).actions).toEqual([]);
  });

  it('a file deleted on disk takes neither of the two with it, nor their folder', async () => {
    await seedDoc('drinks/Café.md', 'the menu');
    await run();
    await seedDoc('drinks/CAFÉ.md', 'the menu');
    await fs.rm(path.join(dir, 'drinks'), { recursive: true });

    for (let i = 0; i < 2; i++) {
      const report = await run();
      expect(conflicts(report.actions)).toHaveLength(1);
      expect(report.summary).toMatchObject({ deleted: 0, failed: 0 });
      expect(await inStore()).toHaveLength(2);
    }
  });

  it('the file on disk is not given the text of a second file that arrives in the store', async () => {
    await seedDoc('Café.md', 'the menu');
    await run();
    await seedDoc('CAFÉ.md', 'the ledger');

    const report = await run();

    expect(await onDisk()).toEqual(['Café.md']);
    expect(await readDisk('Café.md')).toBe('the menu');
    expect(report.summary).toMatchObject({ conflicts: 1, modified: 0, failed: 0 });
  });

  it('a file edited on disk is not written over either of the two', async () => {
    await seedDoc('Café.md', 'the menu');
    await run();
    await seedDoc('CAFÉ.md', 'the menu');
    await writeDisk('Café.md', 'the menu, with cake');

    const report = await run();

    expect(report.summary).toMatchObject({ conflicts: 1, modified: 0, failed: 0 });
    expect(await readDisk('Café.md')).toBe('the menu, with cake');
    for (const link of await links.findByMountPointId(MOUNT_ID)) expect(link.sha256).toBe(shaOf('the menu'));
  });

  it('two folders in the store: nothing in either is copied or deleted', async () => {
    await seedDoc('Café/menu.md', 'the menu');
    await run();
    await seedDoc('CAFÉ/ledger.md', 'the ledger');
    await fs.rm(path.join(dir, 'Café', 'menu.md'));
    await writeDisk('Café/note.md', 'a note');

    const report = await run();

    expect(report.actions.map(a => `${a.kind} ${a.entryKind}`)).toEqual(['conflict folder']);
    expect(await inStore()).toHaveLength(2);
    expect(await onDisk()).toEqual(['Café', path.join('Café', 'note.md')]);
  });

  it('a hard link of an edited file is left alone on disk when the store has a second file of its name', async () => {
    const a = await seedDoc('a.md', 'one text');
    const b = await seedDoc('Café.md', 'one text');
    await links.bindLinkGroup(a.id, b.id);
    await run();
    await seedDoc('CAFÉ.md', 'the ledger');
    await writeDisk('a.md', 'another text');

    const report = await run();

    expect(report.actions.filter(x => /caf/i.test(x.relativePath)).map(x => x.kind)).toEqual(['conflict']);
    expect(await readDisk('Café.md')).toBe('one text');
  });

  describe('one name in the store, spelled otherwise on disk', () => {
    it('a new file goes into the store’s folder, not into a second one', async () => {
      await seedDoc('Café/menu.md', 'the menu');
      await run();
      await fs.rename(path.join(dir, 'Café'), path.join(dir, 'CAFÉ'));
      await writeDisk('CAFÉ/cakes/list.md', 'cakes');

      expect((await run()).summary).toMatchObject({ conflicts: 0, failed: 0 });
      expect(await inStore()).toEqual(['Café/cakes/list.md', 'Café/menu.md']);
      expect((await run()).actions).toEqual([]);
    });

    it('an edit on disk reaches the file in the store', async () => {
      await seedDoc('Café.md', 'the menu');
      await run();
      await fs.rename(path.join(dir, 'Café.md'), path.join(dir, 'CAFÉ.md'));
      await writeDisk('CAFÉ.md', 'the menu, with cake');

      expect((await run()).summary).toMatchObject({ modified: 1, failed: 0 });
      expect((await links.findByMountPointAndPath(MOUNT_ID, 'Café.md'))?.sha256).toBe(shaOf('the menu, with cake'));
      expect(await inStore()).toEqual(['Café.md']);
      expect((await run()).actions).toEqual([]);
    });

    it('an edit of a hard link of it reaches the file on disk', async () => {
      const a = await seedDoc('a.md', 'one text');
      const b = await seedDoc('Café.md', 'one text');
      await links.bindLinkGroup(a.id, b.id);
      await run();
      await fs.rename(path.join(dir, 'Café.md'), path.join(dir, 'CAFÉ.md'));
      await writeDisk('a.md', 'another text');

      expect((await run()).summary).toMatchObject({ failed: 0 });
      expect(await readDisk('CAFÉ.md')).toBe('another text');
      expect((await run()).actions).toEqual([]);
    });
  });
});

describe('--direction', () => {
  it('to-disk leaves the store untouched', async () => {
    await writeDisk('only-on-disk.md', 'body');
    await seedDoc('only-in-store.md', 'body');

    const report = await syncMountPoint(store(), options({ direction: 'to-disk' }));

    expect(await links.findByMountPointAndPath(MOUNT_ID, 'only-on-disk.md')).toBeNull();
    expect(await exists('only-in-store.md')).toBe(true);
    expect(report.summary.skipped).toBe(1);
  });

  it('to-store leaves the disk untouched', async () => {
    await writeDisk('only-on-disk.md', 'body');
    await seedDoc('only-in-store.md', 'body');

    await syncMountPoint(store(), options({ direction: 'to-store' }));

    expect(await links.findByMountPointAndPath(MOUNT_ID, 'only-on-disk.md')).not.toBeNull();
    expect(await exists('only-in-store.md')).toBe(false);
  });
});
