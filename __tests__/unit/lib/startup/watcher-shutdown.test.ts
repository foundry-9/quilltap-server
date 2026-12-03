/**
 * @jest-environment node
 *
 * The filesystem watchers stop as a shutdown drain of the process lifecycle.
 * They used to prepend their own SIGTERM / SIGINT listeners: a second signal
 * ran them again, and the lock-loss and fatal ways out never ran them. A drain
 * starts synchronously at the signal and the teardown that closes the
 * databases waits for it.
 */

import { registerWatcherShutdownDrain, WATCHER_SHUTDOWN_DRAIN } from '@/lib/startup/watcher-shutdown';
import { registerDatabaseTeardown, shutDownGracefully } from '@/lib/process-lifecycle';
import { stopWatcher } from '@/lib/file-storage/watcher';
import { stopMountWatchers } from '@/lib/mount-index/watcher';

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});
jest.mock('@/lib/file-storage/watcher', () => ({ stopWatcher: jest.fn() }));
jest.mock('@/lib/mount-index/watcher', () => ({ stopMountWatchers: jest.fn() }));

const events: string[] = [];
let exitSpy: jest.SpyInstance;
let releaseFilesWatcher: () => void;

beforeEach(() => {
  events.length = 0;
  globalThis.__quilltapProcessLifecycle = undefined;
  jest.mocked(stopMountWatchers).mockReset().mockImplementation(() => { events.push('mount watchers stopped'); });
  jest.mocked(stopWatcher).mockReset().mockImplementation(() => {
    events.push('files watcher stopping');
    return new Promise<void>((resolve) => {
      releaseFilesWatcher = () => {
        events.push('files watcher stopped');
        resolve();
      };
    });
  });
  exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    events.push(`exit:${code}`);
  }) as never);
});

afterEach(() => {
  exitSpy.mockRestore();
  globalThis.__quilltapProcessLifecycle = undefined;
});

describe('registerWatcherShutdownDrain', () => {
  it('takes no signal listener of its own', () => {
    const before = ['SIGTERM', 'SIGINT'].map((s) => process.listenerCount(s));

    registerWatcherShutdownDrain();

    expect(['SIGTERM', 'SIGINT'].map((s) => process.listenerCount(s))).toEqual(before);
    expect(globalThis.__quilltapProcessLifecycle?.drains.has(WATCHER_SHUTDOWN_DRAIN)).toBe(true);
  });

  it('stops both watchers at the signal, and the databases close only after', async () => {
    registerWatcherShutdownDrain();
    registerDatabaseTeardown(() => { events.push('databases closed'); });

    const done = shutDownGracefully('SIGTERM');
    // Synchronously at the signal: the mount watchers and their timers.
    expect(events).toEqual(['mount watchers stopped', 'files watcher stopping']);
    expect(stopWatcher).toHaveBeenCalledWith({ flushPendingDeletes: false });

    releaseFilesWatcher();
    await done;

    expect(events).toEqual([
      'mount watchers stopped',
      'files watcher stopping',
      'files watcher stopped',
      'databases closed',
      'exit:0',
    ]);
  });

  it('still stops the files watcher when the mount watchers throw', async () => {
    jest.mocked(stopMountWatchers).mockImplementation(() => { throw new Error('watch handle gone'); });
    jest.mocked(stopWatcher).mockResolvedValue(undefined);
    registerWatcherShutdownDrain();

    await shutDownGracefully('SIGINT');

    expect(stopWatcher).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('is one drain however many times start-up registers it', () => {
    registerWatcherShutdownDrain();
    registerWatcherShutdownDrain();

    expect(globalThis.__quilltapProcessLifecycle?.drains.size).toBe(1);
  });
});
