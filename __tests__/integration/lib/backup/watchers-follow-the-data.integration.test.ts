/**
 * The folder watchers follow a restore and a wipe (refactor 5.1, S15.P4, L286).
 * Only the Scriptorium's own actions started and stopped them, so a folder store
 * that a restore brought was not watched until the next start, and the watcher of
 * a store that was wiped ran on.
 *
 * On a real instance and real folders. The watcher's core is a stand-in that says
 * which folders are watched, and through which the tests send an event.
 */

interface MockWatcher {
  root: string;
  open: boolean;
  on: { file: (rel: string) => Promise<void> };
}
const mockWatchers: MockWatcher[] = [];
jest.mock('@/lib/files/recursive-watcher', () => ({
  createRecursiveWatcher: jest.fn((spec: { root: string; on: MockWatcher['on'] }) => {
    const made = { root: spec.root, open: true, on: spec.on };
    mockWatchers.push(made);
    return { mode: 'native', close: () => { made.open = false; } };
  }),
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeAllSessions: jest.fn(() => 0), disposeChatSessions: jest.fn(() => 0) },
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  ...jest.requireActual('@/lib/realtime/bus'),
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

// What a test puts after a late step of a restore or a wipe: a failure, or damage.
const mockAfter: { restoreStep?: () => void; deleteStep?: () => void; indexing?: () => Promise<void> } = {};
jest.mock('@/lib/startup/reconcile-embedding-dimensions', () => {
  const actual = jest.requireActual('@/lib/startup/reconcile-embedding-dimensions');
  return {
    ...actual,
    reconcileEmbeddingDimensions: async (...args: unknown[]) => {
      const result = await actual.reconcileEmbeddingDimensions(...args);
      mockAfter.restoreStep?.();
      return result;
    },
  };
});
jest.mock('@/lib/mount-index/built-in-stores', () => {
  const actual = jest.requireActual('@/lib/mount-index/built-in-stores');
  return {
    ...actual,
    ensureBuiltInStoresOrWarning: async (...args: unknown[]) => {
      const result = await actual.ensureBuiltInStoresOrWarning(...args);
      mockAfter.deleteStep?.();
      return result;
    },
  };
});
jest.mock('@/lib/mount-index/scanner', () => {
  const actual = jest.requireActual('@/lib/mount-index/scanner');
  return {
    ...actual,
    processMountFile: async (...args: unknown[]) => {
      await mockAfter.indexing?.();
      return actual.processMountFile(...args);
    },
  };
});

import '../../../helpers/real-instance-mocks';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { withJobsHeld } from '../../../helpers/jobs-held';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteAllUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { startMountWatchers, stopMountWatchers } from '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';

let instance: RealInstance;
let root: string;
let counter = 0;
const scratch: string[] = [];

const repos = () => getRepositories();
const openRoots = () => mockWatchers.filter((watcher) => watcher.open).map((watcher) => watcher.root);
const wipeAll = () => withJobsHeld(() => deleteAllUserData());
const storeThere = (id: string) =>
  getRawMountIndexDatabase()!.prepare('SELECT 1 FROM doc_mount_points WHERE id = ?').get(id) !== undefined;
const linksOf = (id: string) =>
  getRawMountIndexDatabase()!.prepare('SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ?').pluck().all(id);

/** A folder with one document, and a store that reads it. */
async function folderStore(name: string): Promise<{ id: string; name: string; folder: string }> {
  counter += 1;
  const folder = path.join(root, `${name}-${counter}`);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'tides.md'), 'High water at four.');
  const store = await repos().docMountPoints.create({
    name: `${name} ${counter}`, basePath: folder, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  });
  return { id: store.id, name: store.name, folder };
}

async function backUp(): Promise<string> {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  scratch.push(path.dirname(zipPath));
  return zipPath;
}

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watchers-follow-the-data-')));
  scratch.push(root);
  instance = await startRealInstance('watchers-follow-the-data', { template: true });
}, 240_000);
beforeEach(async () => {
  await wipeAll();
  stopMountWatchers();
  mockWatchers.length = 0;
  mockPublishRealtime.mockReset();
}, 120_000);
afterEach(() => {
  delete mockAfter.restoreStep;
  delete mockAfter.deleteStep;
  delete mockAfter.indexing;
});
afterAll(async () => {
  stopMountWatchers();
  await instance?.stop();
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a restore', () => {
  it('that brings a folder store has its folder watched, before the windows are told to read again', async () => {
    const { folder } = await folderStore('Charts');
    const zip = await backUp();
    await wipeAll();
    expect(openRoots()).toEqual([]);
    const atAll: string[][] = [];
    mockPublishRealtime.mockImplementation((topic: string) => { if (topic === 'all') atAll.push(openRoots()); });

    const summary = await restore(zip, { mode: 'replace' });

    expect(openRoots()).toEqual([folder]);
    expect(atAll).toEqual([[folder]]);
    expect(summary.warnings.join('\n')).not.toMatch(/watch/i);
  }, 120_000);

  it('that replaces the stores watches those of the backup, and no longer the ones that went', async () => {
    const kept = await folderStore('Charts');
    const zip = await backUp();
    const gone = await folderStore('Letters');
    await startMountWatchers();
    expect(openRoots().sort()).toEqual([kept.folder, gone.folder].sort());

    await restore(zip, { mode: 'replace' });

    expect(openRoots()).toEqual([kept.folder]);
  }, 120_000);

  it('beside what is here watches the store it adds, and leaves the watchers that run alone', async () => {
    const { folder } = await folderStore('Charts');
    const zip = await backUp();
    await startMountWatchers();

    await restore(zip, { mode: 'new-account' });

    expect(mockWatchers).toMatchObject([{ root: folder, open: true }, { root: folder, open: true }]);
  }, 120_000);

  it.each(['replace', 'new-account'] as const)('that stops halfway watches the stores it left (%s)', async (mode) => {
    const { folder } = await folderStore('Charts');
    const zip = await backUp();
    await wipeAll();
    mockAfter.restoreStep = () => { throw new Error('the lamp went out'); };

    await expect(restore(zip, { mode })).rejects.toThrow('the lamp went out');

    expect(openRoots()).toEqual([folder]);
  }, 120_000);

  it.each(['replace', 'new-account'] as const)('that brings a store whose folder is not here names it (%s)', async (mode) => {
    const away = await folderStore('Charts');
    const { folder } = await folderStore('Letters');
    const zip = await backUp();
    await wipeAll();
    fs.renameSync(away.folder, `${away.folder}-unplugged`);

    const summary = await restore(zip, { mode });

    expect(openRoots()).toEqual([folder]);
    expect(summary.warnings.filter((warning) => /could not open the folders/.test(warning))).toEqual([
      expect.stringMatching(new RegExp(`document stores: ${away.name}\\.`)),
    ]);
  }, 120_000);

  it('whose stores cannot be read at the end says that their folders are not watched', async () => {
    await folderStore('Charts');
    const zip = await backUp();
    await wipeAll();
    let mend = () => {};
    mockAfter.restoreStep = () => { mend = instance.breakTable('doc_mount_points'); };
    try {
      const summary = await restore(zip, { mode: 'replace' });
      expect(summary.warnings).toContainEqual(expect.stringMatching(/could not start watching the folders/i));
    } finally {
      mend();
    }
  }, 120_000);
});

describe('Delete All Data', () => {
  it('leaves no folder watched, and an event of a watcher that ran writes nothing', async () => {
    const { id, folder } = await folderStore('Charts');
    await startMountWatchers();
    expect(openRoots()).toEqual([folder]);

    await wipeAll();

    expect(openRoots()).toEqual([]);
    await mockWatchers[0].on.file('tides.md');
    expect(linksOf(id)).toEqual([]);
  }, 120_000);

  it('waits for a file that is being indexed, so that its entry goes with the rest', async () => {
    const { id } = await folderStore('Charts');
    await startMountWatchers();
    let started!: () => void;
    const indexing = new Promise<void>((resolve) => { started = resolve; });
    let storeWasThere: boolean | undefined;
    mockAfter.indexing = async () => {
      started();
      await new Promise((resolve) => setTimeout(resolve, 300));
      storeWasThere = storeThere(id);
    };
    const event = mockWatchers[0].on.file('tides.md');
    await indexing;

    await wipeAll();
    await event;

    expect(storeWasThere).toBe(true);
    expect(linksOf(id)).toEqual([]);
  }, 120_000);

  it('that cannot empty a table has stopped the watchers, and ends with those its rows ask for', async () => {
    const { folder } = await folderStore('Charts');
    await startMountWatchers();
    const mend = instance.breakTable('tags');
    try {
      await expect(wipeAll()).rejects.toThrow();
    } finally {
      mend();
    }

    expect(mockWatchers).toMatchObject([{ root: folder, open: false }, { root: folder, open: true }]);
  }, 120_000);

  it('that stops once the stores are gone leaves none watched', async () => {
    const { folder } = await folderStore('Charts');
    await startMountWatchers();
    mockAfter.deleteStep = () => { throw new Error('the lamp went out'); };

    await expect(wipeAll()).rejects.toThrow('the lamp went out');

    expect(mockWatchers).toMatchObject([{ root: folder, open: false }]);
  }, 120_000);

  it('says so when it cannot read which folders are still to be watched', async () => {
    let mend = () => {};
    mockAfter.deleteStep = () => { mend = instance.breakTable('doc_mount_points'); };
    try {
      const summary = await wipeAll();
      expect(summary.warnings).toEqual([expect.stringMatching(/could not start watching the folders/i)]);
    } finally {
      mend();
    }
  }, 120_000);
});
