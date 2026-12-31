/**
 * A folder deleted on one side, whose copy on the other holds a file the sync
 * ignores: the removal could only fail, on every run (#1075).
 *
 * Whole runs over a real temp directory, with the real walks, planner, disk
 * applier and manifest. The store is two arrays behind the repositories.
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { syncMountPoint } from '@/lib/mount-index/sync';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { SyncAction, SyncOptions } from '@/lib/mount-index/sync/types';

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/mount-index/store-row-counts', () => ({ countStoreLinks: () => 0, countStoreFolders: () => 0 }));
jest.mock('@/lib/mount-index/character-vault', () => ({ getArchivedCharacterVaultMountPointIds: async () => [] }));
jest.mock('@/lib/mount-index/persistent-target', () => ({ checkPersistentTarget: async () => ({ persistent: true }) }));
jest.mock('@/lib/mount-index/sync/apply-store', () => ({ applyStoreAction: jest.fn(), readStoreBytes: jest.fn() }));

const applyStore = jest.requireMock('@/lib/mount-index/sync/apply-store') as { applyStoreAction: jest.Mock; readStoreBytes: jest.Mock };
const getRepositories = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;

const AT = '2026-01-02T00:00:00.000Z';
const TEXT = 'Once upon a tide.\n';
const store = {
  id: 'mp-1', name: 'Lore', mountType: 'database', enabled: true, conversionStatus: 'idle', scanStatus: 'idle',
  storeType: 'documents', excludePatterns: [], basePath: '',
} as unknown as DocMountPoint;

const folderRow = (folderPath: string) => ({ id: folderPath, path: folderPath, updatedAt: AT, createdAt: AT });
const linkRow = (relativePath: string) => ({
  id: relativePath, fileId: relativePath, relativePath, fileType: 'markdown',
  sha256: createHash('sha256').update(TEXT).digest('hex'), fileSizeBytes: TEXT.length, lastModified: AT, createdAt: AT,
});

describe('a deleted folder whose other copy holds a file the sync ignores', () => {
  let dir: string;
  let folders: ReturnType<typeof folderRow>[];
  let links: ReturnType<typeof linkRow>[];

  const run = async (over: Partial<SyncOptions> = {}) => {
    const report = await syncMountPoint(store, {
      targetPath: dir, dryRun: false, direction: 'both', prefer: 'newer', propagateDeletes: true, useManifest: true, ...over,
    });
    return { failed: report.summary.failed, lines: report.actions.map(a => `${a.kind} ${a.side ?? '—'} ${a.relativePath}`), report };
  };
  const there = (relativePath: string) => fs.stat(path.join(dir, relativePath)).then(() => true, () => false);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-sync-ignored-'));
    folders = [folderRow('drafts')];
    links = [linkRow('drafts/a.md')];
    getRepositories.mockReturnValue({
      docMountPoints: { findById: async () => store }, // the writers' guard reads the store's own row
      docMountFolders: { findByMountPointId: async () => [...folders] },
      docMountFileLinks: { findByMountPointId: async () => [...links] },
    });
    applyStore.readStoreBytes.mockResolvedValue(Buffer.from(TEXT));
    applyStore.applyStoreAction.mockImplementation(async (_id: string, action: SyncAction) => {
      if (action.kind === 'delete') links = links.filter(l => l.relativePath !== action.relativePath);
      if (action.kind === 'rmdir') {
        if (links.some(l => l.relativePath.startsWith(`${action.relativePath}/`))) throw new Error('Folder is not empty');
        folders = folders.filter(f => f.path !== action.relativePath);
      }
    });
    expect((await run()).failed).toBe(0);
    expect(await there('drafts/a.md')).toBe(true);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('on disk: every run skips it without failing, and it goes once the file has', async () => {
    await fs.writeFile(path.join(dir, 'drafts', '.DS_Store'), 'x');
    folders = [];
    links = [];

    const dry = await run({ dryRun: true });
    expect(dry.lines).toEqual(['skip — drafts', 'delete disk drafts/a.md']);

    const first = await run();
    expect(first).toMatchObject({ failed: 0, lines: ['skip — drafts', 'delete disk drafts/a.md'] });
    expect(first.report.actions[0].reason).toContain('drafts/.DS_Store');
    expect(await run()).toMatchObject({ failed: 0, lines: ['skip — drafts'] });
    expect(await there('drafts/.DS_Store')).toBe(true);

    await fs.rm(path.join(dir, 'drafts', '.DS_Store'));
    expect(await run()).toMatchObject({ failed: 0, lines: ['rmdir disk drafts'] });
    expect(await there('drafts')).toBe(false);
    expect((await run()).lines).toEqual([]);
  });

  it('in the store: the same', async () => {
    links.push(linkRow('drafts/.outline.md'));
    await fs.rm(path.join(dir, 'drafts'), { recursive: true });

    const first = await run();
    expect(first).toMatchObject({ failed: 0, lines: ['skip — drafts', 'delete store drafts/a.md'] });
    expect(first.report.actions[0].reason).toContain('drafts/.outline.md');
    expect(await run()).toMatchObject({ failed: 0, lines: ['skip — drafts'] });

    links = [];
    expect(await run()).toMatchObject({ failed: 0, lines: ['rmdir store drafts'] });
    expect(folders).toEqual([]);
    expect((await run()).lines).toEqual([]);
  });
});
