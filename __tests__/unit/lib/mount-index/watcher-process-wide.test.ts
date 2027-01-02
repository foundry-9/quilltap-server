/**
 * A store's watcher is process-wide (#474).
 *
 * `watcher.ts` can be evaluated once per bundle. Before the 5.0 port's V4,
 * start-up started the watchers in the instrumentation copy, and the
 * Scriptorium's routes stopped and restarted them through the route copy. With a plain module-level map the route copy
 * saw no watcher, so disabling or deleting a store left the first copy's
 * watcher running. These tests load the module twice, as two bundles would.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { fakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/scanner', () => ({}));
jest.mock('@/lib/files/recursive-watcher', () => ({ createRecursiveWatcher: jest.fn() }));

/** The store rows, as they are when a watcher asks. */
const rows = new Map<string, DocMountPoint>();
/** The ids of the switched-on stores whose rows are damaged. */
let damaged: string[] = [];
let repos: FakeRepositories;

type WatcherModule = typeof import('@/lib/mount-index/watcher');
type EventsModule = typeof import('@/lib/mount-index/db-store-events');

/** Inside `isolateModules`: the copy's own stand-in of the factory answers the one container. */
function shareRepositories(): void {
  const factory = require('@/lib/repositories/factory') as typeof import('@/lib/repositories/factory');
  jest.mocked(factory.getRepositories).mockImplementation(() => repos.container);
}

/** A fresh copy of a module, as a second bundle would evaluate it. */
function freshCopy<T>(modulePath: string): T {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    shareRepositories();
    loaded = require(modulePath) as T;
  });
  return loaded as T;
}

/** Write a folder store's row, and answer its id. */
function storeId(id: string, basePath: string, enabled = true, changes: Partial<DocMountPoint> = {}): string {
  rows.set(id, {
    id,
    name: `Store ${id}`,
    basePath,
    mountType: 'filesystem',
    enabled,
    includePatterns: [],
    excludePatterns: [],
    ...changes,
  } as DocMountPoint);
  return id;
}

describe('mount watchers across bundle copies', () => {
  let basePath: string;
  const closes: jest.Mock[] = [];

  beforeAll(() => {
    basePath = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-watcher-process-wide-'));
  });

  afterAll(() => {
    fs.rmSync(basePath, { recursive: true, force: true });
  });

  beforeEach(() => {
    watcherCopy().stopMountWatchers();
    closes.length = 0;
    rows.clear();
    damaged = [];
    repos = fakeRepositories({
      docMountPoints: {
        refreshStats: async () => undefined,
        findById: async (id) => rows.get(id) ?? null,
        findEnabledWithUnread: async () => ({ stores: [...rows.values()].filter((row) => row.enabled), unread: damaged }),
      },
    });
  });

  /**
   * Load a copy of the watcher. Each isolated copy gets its own instance of
   * the recursive-watcher mock, so its behaviour is wired as the copy loads;
   * every watcher it makes records its close in `closes`.
   */
  function watcherCopy(): WatcherModule {
    let loaded: WatcherModule | undefined;
    jest.isolateModules(() => {
      shareRepositories();
      const rw = require('@/lib/files/recursive-watcher') as { createRecursiveWatcher: jest.Mock };
      rw.createRecursiveWatcher.mockImplementation(() => {
        const close = jest.fn();
        closes.push(close);
        return { mode: 'native', close };
      });
      loaded = require('@/lib/mount-index/watcher') as WatcherModule;
    });
    return loaded as WatcherModule;
  }

  it('detaching through another copy closes the watcher the first copy started', async () => {
    const startupBundle = watcherCopy();
    const routeBundle = watcherCopy();

    await startupBundle.attachMountPoint(storeId('mp-detach', basePath));
    expect(closes).toHaveLength(1);

    await routeBundle.detachMountPoint('mp-detach');

    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  it('refreshing a disabled store through another copy closes the first copy\'s watcher', async () => {
    const startupBundle = watcherCopy();
    const routeBundle = watcherCopy();

    await startupBundle.attachMountPoint(storeId('mp-disable', basePath));
    await routeBundle.refreshMountPoint(storeId('mp-disable', basePath, false));

    expect(closes).toHaveLength(1);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  it('refreshing an enabled store through another copy leaves exactly one watcher running', async () => {
    const startupBundle = watcherCopy();
    const routeBundle = watcherCopy();

    await startupBundle.attachMountPoint(storeId('mp-refresh', basePath));
    await routeBundle.refreshMountPoint(storeId('mp-refresh', basePath));

    // The old watcher closed, one new one started.
    expect(closes).toHaveLength(2);
    expect(closes[0]).toHaveBeenCalledTimes(1);
    expect(closes[1]).not.toHaveBeenCalled();

    // Attaching again through either copy does not start a second watcher.
    await startupBundle.attachMountPoint(storeId('mp-refresh', basePath));
    expect(closes).toHaveLength(2);

    // Stopping everything through the first copy reaches the watcher the
    // second copy started.
    startupBundle.stopMountWatchers();
    expect(closes[1]).toHaveBeenCalledTimes(1);
  });

  /** Hold every look at the store's folder until `release`; `reached` says how many have asked. */
  function holdFolder() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = 0;
    const spy = jest.spyOn(fs.promises, 'stat').mockImplementation(async () => { reached += 1; await gate; return fs.statSync(basePath); });
    return { release, reached: () => reached, restore: () => spy.mockRestore() };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const open = () => closes.filter((close) => close.mock.calls.length === 0);

  it('two overlapping refreshes leave one open watcher (L177)', async () => {
    const watcher = watcherCopy();
    const other = watcherCopy();
    const folder = holdFolder();
    try {
      const both = [watcher.refreshMountPoint(storeId('mp-overlap', basePath)), other.refreshMountPoint(storeId('mp-overlap', basePath))];
      await settle();
      expect(folder.reached()).toBeGreaterThan(0);
      folder.release();
      await Promise.all(both);
    } finally {
      folder.restore();
    }

    expect(open()).toHaveLength(1);
    await watcher.detachMountPoint('mp-overlap');
    expect(open()).toHaveLength(0);
  });

  it('a detach while a watcher is starting leaves none (L177)', async () => {
    const watcher = watcherCopy();
    const folder = holdFolder();
    try {
      const starting = watcher.refreshMountPoint(storeId('mp-gone', basePath));
      await settle();
      const stopping = watcher.detachMountPoint('mp-gone');
      await settle();
      folder.release();
      await Promise.all([starting, stopping]);
    } finally {
      folder.restore();
    }

    expect(open()).toHaveLength(0);
  });

  it('stopping every watcher while one is starting leaves none', async () => {
    const watcher = watcherCopy();
    const folder = holdFolder();
    try {
      const starting = watcher.attachMountPoint(storeId('mp-shutdown', basePath));
      await settle();
      watcher.stopMountWatchers();
      folder.release();
      await starting;
    } finally {
      folder.restore();
    }

    expect(open()).toHaveLength(0);
  });

  describe('reconcileMountWatchers (S15.P4)', () => {
    /** The stores of `ids`, each watched by a watcher that the start-up copy made. */
    async function watched(...ids: string[]): Promise<void> {
      for (const id of ids) storeId(id, basePath);
      await watcherCopy().startMountWatchers();
      expect(open()).toHaveLength(ids.length);
    }

    it('through another copy starts what is missing and leaves what is right alone', async () => {
      await watched('mp-right');
      storeId('mp-new', basePath);
      storeId('mp-off', basePath, false);
      storeId('mp-db', '', true, { mountType: 'database' });

      expect(await watcherCopy().reconcileMountWatchers()).toEqual({ failed: [], unreachable: [], unread: [] });

      expect(closes).toHaveLength(2);
      expect(open()).toHaveLength(2);
    });

    it.each<[string, () => void]>([
      ['gone', () => { rows.delete('mp-was'); }],
      ['switched off', () => { storeId('mp-was', basePath, false); }],
      ['kept in the database', () => { storeId('mp-was', '', true, { mountType: 'database' }); }],
    ])('through another copy closes the watcher of a store that is %s', async (_why, change) => {
      await watched('mp-was');
      change();

      await watcherCopy().reconcileMountWatchers();

      expect(closes).toHaveLength(1);
      expect(open()).toHaveLength(0);
    });

    it.each<[string, (folder: string) => Partial<DocMountPoint>]>([
      ['another folder', (folder) => ({ basePath: folder })],
      ['other files to take', () => ({ includePatterns: ['*.md'] })],
      ['other files to leave out', () => ({ excludePatterns: ['drafts'] })],
    ])('through another copy makes another watcher for a store with %s', async (_what, changes) => {
      await watched('mp-was');
      storeId('mp-was', basePath, true, changes(os.tmpdir()));

      await watcherCopy().reconcileMountWatchers();

      expect(closes).toHaveLength(2);
      expect(closes[0]).toHaveBeenCalledTimes(1);
      expect(closes[1]).not.toHaveBeenCalled();
    });

    it('that cannot read the stores throws, and every watcher stays', async () => {
      await watched('mp-one', 'mp-two');
      repos.failReads('docMountPoints', 'findEnabledWithUnread');

      await expect(watcherCopy().reconcileMountWatchers()).rejects.toMatchObject({ code: 'READ_FAILED' });
      await expect(watcherCopy().startMountWatchers()).rejects.toMatchObject({ code: 'READ_FAILED' });
      expect(await watcherCopy().reconcileMountWatchersOrWarning()).toMatch(/your document stores again/);

      expect(open()).toHaveLength(2);
    });

    it('leaves the watcher of a store whose row is damaged, and sees to the others', async () => {
      await watched('mp-damaged');
      rows.delete('mp-damaged');
      damaged = ['mp-damaged'];
      storeId('mp-new', basePath);

      await watcherCopy().reconcileMountWatchers();

      expect(open()).toHaveLength(2);
    });

    it('names a store that could not be read in its turn', async () => {
      storeId('mp-new', basePath);
      repos.failReads('docMountPoints', 'findById');

      expect(await watcherCopy().reconcileMountWatchersOrWarning()).toMatch(/these document stores again: Store mp-new\./);
    });

    const denied = () => Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const never = () => new Promise<never>(() => undefined);
    it.each<[string, number, () => void]>([
      ['is not there', 0, () => { storeId('mp-away', path.join(basePath, 'unplugged')); }],
      ['is a file', 0, () => { storeId('mp-away', __filename); }],
      // It is watched all the same: the folder may be opened to Quilltap later.
      ['may not be read', 1, () => { jest.spyOn(fs.promises, 'access').mockImplementationOnce(denied); }],
      ['is where Quilltap may not look', 0, () => { jest.spyOn(fs.promises, 'stat').mockImplementationOnce(denied); }],
      ['does not answer', 0, () => { jest.spyOn(fs.promises, 'stat').mockImplementationOnce(never); }],
      ['does not answer when it is opened', 0, () => { jest.spyOn(fs.promises, 'access').mockImplementationOnce(never); }],
    ])('names a store whose folder %s, and sees to the others', async (how, watchers, arrange) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      try {
        storeId('mp-away', basePath);
        storeId('mp-new', basePath);
        arrange();

        const asked = watcherCopy().reconcileMountWatchersOrWarning();
        if (how.startsWith('does not answer')) {
          while (jest.getTimerCount() === 0) await settle();
          await jest.advanceTimersByTimeAsync(30_000);
        }

        expect(await asked).toMatch(/could not open the folders of these document stores: Store mp-away\./);
        expect(open()).toHaveLength(1 + watchers);
      } finally {
        jest.useRealTimers();
        jest.restoreAllMocks();
      }
    });

    it('says that a damaged row has no watcher, and nothing of one that has', async () => {
      await watched('mp-watched');
      rows.delete('mp-watched');
      damaged = ['mp-watched'];
      expect(await watcherCopy().reconcileMountWatchersOrWarning()).toBeNull();

      damaged = ['mp-watched', 'mp-damaged'];
      expect(await watcherCopy().reconcileMountWatchersOrWarning()).toMatch(/records of these document stores: mp-damaged\./);
    });

    it('starts nothing more once every watcher has been stopped', async () => {
      await watched('mp-moved');
      storeId('mp-moved', os.tmpdir());
      storeId('mp-new', basePath);
      const watcher = watcherCopy();
      const folder = holdFolder();
      try {
        const reconciling = watcher.reconcileMountWatchers();
        await settle();
        expect(folder.reached()).toBe(1);
        watcher.stopMountWatchers();
        folder.release();
        await reconciling;
      } finally {
        folder.restore();
      }

      expect(closes).toHaveLength(1);
      expect(open()).toHaveLength(0);
    });

    it('is refused in the job child, which holds no watcher', async () => {
      storeId('mp-new', basePath);
      process.env.QUILLTAP_JOB_CHILD = '1';
      try {
        await expect(watcherCopy().reconcileMountWatchers()).rejects.toThrow(/server process only/);
      } finally {
        delete process.env.QUILLTAP_JOB_CHILD;
      }
      expect(closes).toHaveLength(0);
    });
  });

  it('runs the database-store debounce once for a burst, whichever copy loads', async () => {
    jest.useFakeTimers();
    try {
      freshCopy<WatcherModule>('@/lib/mount-index/watcher');
      freshCopy<WatcherModule>('@/lib/mount-index/watcher');
      const routeEvents = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');
      const otherEvents = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');

      routeEvents.emitDocumentWritten({ mountPointId: 'mp-db', relativePath: 'a.md' });
      otherEvents.emitDocumentDeleted({ mountPointId: 'mp-db', relativePath: 'b.md' });
      await jest.runOnlyPendingTimersAsync();

      expect(repos.mocks.docMountPoints.refreshStats).toHaveBeenCalledTimes(1);
      expect(repos.mocks.docMountPoints.refreshStats).toHaveBeenCalledWith('mp-db');
    } finally {
      jest.useRealTimers();
    }
  });
});
