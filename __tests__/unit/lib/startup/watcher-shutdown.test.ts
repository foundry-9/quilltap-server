/**
 * @jest-environment node
 *
 * The document-store watchers stop as a shutdown drain of the process
 * lifecycle. They used to prepend their own SIGTERM / SIGINT listeners: a
 * second signal ran them again, and the lock-loss and fatal ways out never ran
 * them. A drain starts synchronously at the signal and the teardown that
 * closes the databases waits for it.
 */

import { registerWatcherShutdownDrain, WATCHER_SHUTDOWN_DRAIN } from '@/lib/startup/watcher-shutdown';
import { registerDatabaseTeardown, shutDownGracefully } from '@/lib/process-lifecycle';
import { stopMountWatchers } from '@/lib/mount-index/watcher';

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});
jest.mock('@/lib/mount-index/watcher', () => ({ stopMountWatchers: jest.fn() }));

const events: string[] = [];
let exitSpy: jest.SpyInstance;

beforeEach(() => {
  events.length = 0;
  globalThis.__quilltapProcessLifecycle = undefined;
  jest.mocked(stopMountWatchers).mockReset().mockImplementation(() => { events.push('mount watchers stopped'); });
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

  it('stops the mount watchers at the signal, and the databases close only after', async () => {
    registerWatcherShutdownDrain();
    registerDatabaseTeardown(() => { events.push('databases closed'); });

    const done = shutDownGracefully('SIGTERM');
    // Synchronously at the signal: the mount watchers and their timers.
    expect(events).toEqual(['mount watchers stopped']);

    await done;

    expect(events).toEqual(['mount watchers stopped', 'databases closed', 'exit:0']);
  });

  it('still shuts down when the mount watchers throw', async () => {
    jest.mocked(stopMountWatchers).mockImplementation(() => { throw new Error('watch handle gone'); });
    registerWatcherShutdownDrain();

    await shutDownGracefully('SIGINT');

    expect(stopMountWatchers).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('is one drain however many times start-up registers it', () => {
    registerWatcherShutdownDrain();
    registerWatcherShutdownDrain();

    expect(globalThis.__quilltapProcessLifecycle?.drains.size).toBe(1);
  });
});
