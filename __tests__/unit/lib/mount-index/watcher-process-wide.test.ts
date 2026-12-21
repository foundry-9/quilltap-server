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
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({ docMountPoints: { refreshStats: mockRefreshStats } }),
}));

import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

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

function folderStore(id: string, basePath: string, enabled = true): DocMountPoint {
  return {
    id,
    name: `Store ${id}`,
    basePath,
    mountType: 'filesystem',
    enabled,
    includePatterns: [],
    excludePatterns: [],
  } as unknown as DocMountPoint;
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

    await startupBundle.attachMountPoint(folderStore('mp-detach', basePath));
    expect(closes).toHaveLength(1);

    await routeBundle.detachMountPoint('mp-detach');

    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  it('refreshing a disabled store through another copy closes the first copy\'s watcher', async () => {
    const startupBundle = watcherCopy();
    const routeBundle = watcherCopy();

    await startupBundle.attachMountPoint(folderStore('mp-disable', basePath));
    await routeBundle.refreshMountPoint(folderStore('mp-disable', basePath, false));

    expect(closes).toHaveLength(1);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  it('refreshing an enabled store through another copy leaves exactly one watcher running', async () => {
    const startupBundle = watcherCopy();
    const routeBundle = watcherCopy();

    await startupBundle.attachMountPoint(folderStore('mp-refresh', basePath));
    await routeBundle.refreshMountPoint(folderStore('mp-refresh', basePath));

    // The old watcher closed, one new one started.
    expect(closes).toHaveLength(2);
    expect(closes[0]).toHaveBeenCalledTimes(1);
    expect(closes[1]).not.toHaveBeenCalled();

    // Attaching again through either copy does not start a second watcher.
    await startupBundle.attachMountPoint(folderStore('mp-refresh', basePath));
    expect(closes).toHaveLength(2);

    // Stopping everything through the first copy reaches the watcher the
    // second copy started.
    startupBundle.stopMountWatchers();
    expect(closes[1]).toHaveBeenCalledTimes(1);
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
