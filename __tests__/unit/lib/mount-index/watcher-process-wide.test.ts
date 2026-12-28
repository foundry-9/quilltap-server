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

const mockRefreshStats = jest.fn(async () => undefined);
/** The store rows, as they are when a watcher asks. */
const mockRows = new Map<string, unknown>();
const mockFindById = jest.fn(async (id: string) => mockRows.get(id) ?? null);
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({ docMountPoints: { refreshStats: mockRefreshStats, findById: mockFindById } }),
}));

type WatcherModule = typeof import('@/lib/mount-index/watcher');
type EventsModule = typeof import('@/lib/mount-index/db-store-events');

/** A fresh copy of a module, as a second bundle would evaluate it. */
function freshCopy<T>(modulePath: string): T {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    loaded = require(modulePath) as T;
  });
  return loaded as T;
}

/** Write a folder store's row, and answer its id. */
function storeId(id: string, basePath: string, enabled = true): string {
  mockRows.set(id, {
    id,
    name: `Store ${id}`,
    basePath,
    mountType: 'filesystem',
    enabled,
    includePatterns: [],
    excludePatterns: [],
  });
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
    closes.length = 0;
  });

  /**
   * Load a copy of the watcher. Each isolated copy gets its own instance of
   * the recursive-watcher mock, so its behaviour is wired as the copy loads;
   * every watcher it makes records its close in `closes`.
   */
  function watcherCopy(): WatcherModule {
    let loaded: WatcherModule | undefined;
    jest.isolateModules(() => {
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
  function holdAccess() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached = 0;
    const spy = jest.spyOn(fs.promises, 'access').mockImplementation(async () => { reached += 1; await gate; });
    return { release, reached: () => reached, restore: () => spy.mockRestore() };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const open = () => closes.filter((close) => close.mock.calls.length === 0);

  it('two overlapping refreshes leave one open watcher (L177)', async () => {
    const watcher = watcherCopy();
    const other = watcherCopy();
    const access = holdAccess();
    try {
      const both = [watcher.refreshMountPoint(storeId('mp-overlap', basePath)), other.refreshMountPoint(storeId('mp-overlap', basePath))];
      await settle();
      expect(access.reached()).toBeGreaterThan(0);
      access.release();
      await Promise.all(both);
    } finally {
      access.restore();
    }

    expect(open()).toHaveLength(1);
    await watcher.detachMountPoint('mp-overlap');
    expect(open()).toHaveLength(0);
  });

  it('a detach while a watcher is starting leaves none (L177)', async () => {
    const watcher = watcherCopy();
    const access = holdAccess();
    try {
      const starting = watcher.refreshMountPoint(storeId('mp-gone', basePath));
      await settle();
      const stopping = watcher.detachMountPoint('mp-gone');
      await settle();
      access.release();
      await Promise.all([starting, stopping]);
    } finally {
      access.restore();
    }

    expect(open()).toHaveLength(0);
  });

  it('stopping every watcher while one is starting leaves none', async () => {
    const watcher = watcherCopy();
    const access = holdAccess();
    try {
      const starting = watcher.attachMountPoint(storeId('mp-shutdown', basePath));
      await settle();
      watcher.stopMountWatchers();
      access.release();
      await starting;
    } finally {
      access.restore();
    }

    expect(open()).toHaveLength(0);
  });

  it('runs the database-store debounce once for a burst, whichever copy loads', async () => {
    jest.useFakeTimers();
    try {
      freshCopy<WatcherModule>('@/lib/mount-index/watcher');
      freshCopy<WatcherModule>('@/lib/mount-index/watcher');
      const routeEvents = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');
      const otherEvents = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');
      mockRefreshStats.mockClear();

      routeEvents.emitDocumentWritten({ mountPointId: 'mp-db', relativePath: 'a.md' });
      otherEvents.emitDocumentDeleted({ mountPointId: 'mp-db', relativePath: 'b.md' });
      await jest.runOnlyPendingTimersAsync();

      expect(mockRefreshStats).toHaveBeenCalledTimes(1);
      expect(mockRefreshStats).toHaveBeenCalledWith('mp-db');
    } finally {
      jest.useRealTimers();
    }
  });
});
