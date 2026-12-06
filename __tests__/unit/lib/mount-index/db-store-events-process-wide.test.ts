/**
 * @jest-environment node
 *
 * Database-backed store events are process-wide.
 *
 * Next evaluates a module once per bundle. The emitter used to be a plain
 * module-level object, so a delete made through an API route emitted into the
 * route bundle's copy, which no listener heard (the watcher subscribes from
 * the startup bundle), and the store's file count was never refreshed. These
 * tests load each module twice, as two bundles would.
 */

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

const refreshStats = jest.fn(async () => undefined);
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({ docMountPoints: { refreshStats } }),
}));

type EventsModule = typeof import('@/lib/mount-index/db-store-events');

/** A fresh copy of a module, as a second bundle would evaluate it. */
function freshCopy<T>(modulePath: string): T {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    loaded = require(modulePath) as T;
  });
  return loaded as T;
}

describe('database-backed store events', () => {
  beforeEach(() => {
    refreshStats.mockClear();
  });

  it('reach a listener that subscribed through another copy of the module', () => {
    const startupBundle = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');
    const routeBundle = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');
    const heard: string[] = [];
    const off = startupBundle.onDocumentDeleted((event) => heard.push(event.relativePath));

    routeBundle.emitDocumentDeleted({ mountPointId: 'mp-1', relativePath: 'Notes/a.md' });

    expect(heard).toEqual(['Notes/a.md']);
    off();
  });

  it('run the watcher\'s store follow-up once, however many copies of the watcher load', async () => {
    jest.useFakeTimers();
    try {
      freshCopy('@/lib/mount-index/watcher');
      freshCopy('@/lib/mount-index/watcher');
      const routeBundle = freshCopy<EventsModule>('@/lib/mount-index/db-store-events');

      routeBundle.emitDocumentDeleted({ mountPointId: 'mp-2', relativePath: 'a.md' });
      routeBundle.emitDocumentDeleted({ mountPointId: 'mp-2', relativePath: 'b.md' });
      await jest.runOnlyPendingTimersAsync();

      // One debounced follow-up for the burst, from one subscription.
      expect(refreshStats).toHaveBeenCalledTimes(1);
      expect(refreshStats).toHaveBeenCalledWith('mp-2');
    } finally {
      jest.useRealTimers();
    }
  });
});
