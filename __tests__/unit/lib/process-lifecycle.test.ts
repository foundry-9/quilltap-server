/**
 * How the server process stops (#411). Before, the database client closed the
 * databases and deleted the lock file the moment SIGTERM arrived, while
 * `server.ts` (now `server/main.ts`) let requests run on and the job host gave its child five seconds
 * more; the fatal handlers closed only the main database. This suite pins the
 * one order every way out now takes:
 *
 *   - a stop signal drains first (every drain at once), then tears down, then
 *     exits — 0 when the drains finished, 1 when the window ran out;
 *   - a second signal, a fatal error or a failed shutdown tears down at once
 *     and exits 1;
 *   - the teardown runs once and never lets a throw escape;
 *   - the handlers install once per process, and never in the job child.
 */

import {
  SHUTDOWN_DRAIN_TIMEOUT_MS,
  SIGNAL_REPEAT_WINDOW_MS,
  handleUncaughtException,
  handleUnhandledRejection,
  installProcessLifecycleHandlers,
  registerDatabaseTeardown,
  registerProvisionalDatabaseTeardown,
  registerShutdownDrain,
  runProcessTeardown,
  shutDownGracefully,
  tearDownAndExit,
} from '@/lib/process-lifecycle';
import { logger } from '@/lib/logger';

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});

const mockFlushLogs = jest.fn();
jest.mock('@/lib/logging/transports/file', () => ({
  flushFileTransportsSync: () => mockFlushLogs(),
}));

/** The child logger the module took at load (every child is the same mock here). */
const log = jest.mocked(logger.child({ module: 'process-lifecycle' }));

/** Everything that happened, in order. */
const events: string[] = [];

/** A promise and the means to settle it from outside. */
function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let pending promise callbacks run. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

let exitSpy: jest.SpyInstance;
let savedJobChild: string | undefined;

beforeEach(() => {
  jest.clearAllMocks();
  events.length = 0;
  globalThis.__quilltapProcessLifecycle = undefined;
  exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    events.push(`exit:${code}`);
  }) as never);
  savedJobChild = process.env.QUILLTAP_JOB_CHILD;
  delete process.env.QUILLTAP_JOB_CHILD;
});

afterEach(() => {
  exitSpy.mockRestore();
  globalThis.__quilltapProcessLifecycle = undefined;
  jest.useRealTimers();
  if (savedJobChild === undefined) delete process.env.QUILLTAP_JOB_CHILD;
  else process.env.QUILLTAP_JOB_CHILD = savedJobChild;
});

function registerRecordingTeardown(): jest.Mock {
  const teardown = jest.fn((reason: string) => {
    events.push(`teardown:${reason}`);
  });
  registerDatabaseTeardown(teardown);
  return teardown;
}

describe('the graceful way out (a stop signal)', () => {
  it('drains, then tears down, then exits 0', async () => {
    const http = deferred();
    registerShutdownDrain('http server', async () => {
      events.push('http:start');
      await http.promise;
      events.push('http:done');
    });
    registerRecordingTeardown();

    const done = shutDownGracefully('SIGTERM');
    await flush();
    expect(events).toEqual(['http:start']);

    http.resolve();
    await done;

    expect(events).toEqual(['http:start', 'http:done', 'teardown:SIGTERM', 'exit:0']);
    expect(log.info).toHaveBeenCalledWith('Shutting down', { signal: 'SIGTERM' });
  });

  it('runs every drain at once and waits for the last of them before tearing down', async () => {
    const http = deferred();
    const child = deferred();
    registerShutdownDrain('http server', async () => {
      events.push('http:start');
      await http.promise;
    });
    registerShutdownDrain('background-job child', async () => {
      events.push('child:start');
      await child.promise;
      events.push('child:done');
    });
    const teardown = registerRecordingTeardown();

    const done = shutDownGracefully('SIGINT');
    await flush();
    expect(events).toEqual(['http:start', 'child:start']);

    http.resolve();
    await flush();
    expect(teardown).not.toHaveBeenCalled();

    child.resolve();
    await done;
    expect(events).toEqual(['http:start', 'child:start', 'child:done', 'teardown:SIGINT', 'exit:0']);
  });

  it('logs a drain that fails and carries on', async () => {
    registerShutdownDrain('http server', async () => {
      throw new Error('socket trouble');
    });
    registerRecordingTeardown();

    await shutDownGracefully('SIGTERM');

    expect(log.warn).toHaveBeenCalledWith('Shutdown drain failed', { name: 'http server', error: 'socket trouble' });
    expect(events).toEqual(['teardown:SIGTERM', 'exit:0']);
  });

  it('tears down and exits 1 when the drain window runs out', async () => {
    jest.useFakeTimers();
    registerShutdownDrain('http server', () => new Promise<void>(() => { /* a request that never ends */ }));
    registerRecordingTeardown();

    const done = shutDownGracefully('SIGTERM');
    await jest.advanceTimersByTimeAsync(SHUTDOWN_DRAIN_TIMEOUT_MS - 1);
    expect(events).toEqual([]);

    await jest.advanceTimersByTimeAsync(1);
    await done;

    expect(events).toEqual(['teardown:SIGTERM', 'exit:1']);
    expect(log.warn).toHaveBeenCalledWith('Shutdown timed out, forcing exit', {
      timeoutMs: SHUTDOWN_DRAIN_TIMEOUT_MS,
      pending: ['http server'],
    });
  });

  it('tears down at once and exits 1 on a second signal, without waiting for the drain', async () => {
    const http = deferred();
    registerShutdownDrain('http server', () => http.promise);
    const teardown = registerRecordingTeardown();

    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const first = shutDownGracefully('SIGTERM');
    await flush();
    now += SIGNAL_REPEAT_WINDOW_MS;
    await shutDownGracefully('SIGTERM');
    clock.mockRestore();

    expect(events).toEqual(['teardown:forced: SIGTERM', 'exit:1']);
    expect(log.warn).toHaveBeenCalledWith('Forced exit on second signal', { signal: 'SIGTERM' });

    // Were the process still alive when the drain ended, the teardown would
    // not run a second time.
    http.resolve();
    await first;
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  // P2: a Ctrl-C reaches the server from the terminal and again from a
  // launcher that forwards it; the copy must not force the exit.
  it('ignores a repeat of the same signal that arrives at once, and keeps draining', async () => {
    const http = deferred();
    registerShutdownDrain('http server', () => http.promise);
    registerRecordingTeardown();

    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const first = shutDownGracefully('SIGINT');
    await flush();
    now += SIGNAL_REPEAT_WINDOW_MS - 1;
    await shutDownGracefully('SIGINT');
    clock.mockRestore();

    expect(events).toEqual([]);
    expect(log.warn).not.toHaveBeenCalledWith('Forced exit on second signal', expect.anything());

    http.resolve();
    await first;
    expect(events).toEqual(['teardown:SIGINT', 'exit:0']);
  });

  it('still forces the exit on a different signal, however soon', async () => {
    const http = deferred();
    registerShutdownDrain('http server', () => http.promise);
    registerRecordingTeardown();

    const first = shutDownGracefully('SIGINT');
    await flush();
    await shutDownGracefully('SIGTERM');

    expect(events).toEqual(['teardown:forced: SIGTERM', 'exit:1']);
    http.resolve();
    await first;
  });

  // Closing a terminal reaches the server as SIGHUP, more than once, and as
  // the SIGTERM the development supervisor sends on: one stop.
  it.each([
    ['SIGHUP', 'SIGTERM'],
    ['SIGTERM', 'SIGHUP'],
    ['SIGHUP', 'SIGHUP'],
  ])('takes %s and then %s, however far apart, for one stop', async (first, second) => {
    const http = deferred();
    registerShutdownDrain('http server', () => http.promise);
    registerRecordingTeardown();

    let now = 1_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const done = shutDownGracefully(first);
    await flush();
    now += SIGNAL_REPEAT_WINDOW_MS * 10;
    await shutDownGracefully(second);
    clock.mockRestore();
    expect(events).toEqual([]);

    http.resolve();
    await done;
    expect(events).toEqual([`teardown:${first}`, 'exit:0']);
  });

  it('drains and then exits with the code it was given', async () => {
    registerShutdownDrain('http server', async () => { events.push('drain'); });
    registerRecordingTeardown();

    await shutDownGracefully('no port', { exitCode: 1 });

    expect(events).toEqual(['drain', 'teardown:no port', 'exit:1']);
  });

  it('still exits when no drain and no teardown were registered', async () => {
    await shutDownGracefully('SIGTERM');

    expect(events).toEqual(['exit:0']);
    expect(log.debug).toHaveBeenCalledWith('No database teardown registered; nothing to close', { reason: 'SIGTERM' });
  });

  it('replaces a drain registered again under the same name', async () => {
    registerShutdownDrain('http server', async () => { events.push('old'); });
    registerShutdownDrain('http server', async () => { events.push('new'); });

    await shutDownGracefully('SIGTERM');

    expect(events).toEqual(['new', 'exit:0']);
  });
});

describe('the teardown', () => {
  it('runs once, however many ways out reach it', () => {
    const teardown = registerRecordingTeardown();

    runProcessTeardown('instance lock lost');
    runProcessTeardown('SIGTERM');

    expect(teardown.mock.calls).toEqual([['instance lock lost']]);
  });

  it('never lets a throw escape', async () => {
    registerDatabaseTeardown(() => {
      throw new Error('close trouble');
    });

    expect(() => runProcessTeardown('SIGTERM')).not.toThrow();
    expect(log.error).toHaveBeenCalledWith('Process teardown threw', { reason: 'SIGTERM', error: 'close trouble' });
  });

  it('lets the exit happen after a teardown that throws', async () => {
    registerDatabaseTeardown(() => {
      throw new Error('close trouble');
    });

    await shutDownGracefully('SIGTERM');

    expect(events).toEqual(['exit:0']);
  });
});

describe('tearDownAndExit (every way out with no drain)', () => {
  it('tears down at once and exits 1, without running a drain', () => {
    registerShutdownDrain('http server', async () => { events.push('drain'); });
    registerRecordingTeardown();

    tearDownAndExit('server failed to start');

    expect(events).toEqual(['teardown:server failed to start', 'exit:1']);
  });

  it('runs whichever teardown was registered last: start-up’s, then the backend’s', () => {
    registerDatabaseTeardown((reason) => { events.push(`start-up:${reason}`); });
    registerDatabaseTeardown((reason) => { events.push(`backend:${reason}`); });

    tearDownAndExit('instance lock lost');

    expect(events).toEqual(['backend:instance lock lost', 'exit:1']);
  });

  it('fills an empty slot with a provisional teardown, but never displaces one', () => {
    expect(registerProvisionalDatabaseTeardown((reason) => { events.push(`start-up:${reason}`); })).toBe(true);
    registerDatabaseTeardown((reason) => { events.push(`backend:${reason}`); });
    expect(registerProvisionalDatabaseTeardown((reason) => { events.push(`start-up again:${reason}`); })).toBe(false);

    tearDownAndExit('SIGTERM');

    expect(events).toEqual(['backend:SIGTERM', 'exit:1']);
  });

  it('still exits when no teardown was registered', () => {
    tearDownAndExit('migrations failed');

    expect(events).toEqual(['exit:1']);
  });
});

// #943: the file log appends asynchronously, so the last lines have to be
// written out after everything that logs and before the exit.
describe('the log flush', () => {
  beforeEach(() => {
    mockFlushLogs.mockImplementation(() => { events.push('flush'); });
    log.debug.mockImplementation(() => { events.push('log'); });
  });

  afterEach(() => {
    mockFlushLogs.mockReset();
    log.debug.mockReset();
  });

  it('is the last thing before the exit on the graceful way out', async () => {
    registerRecordingTeardown();

    await shutDownGracefully('SIGTERM');

    expect(events.slice(-4)).toEqual(['teardown:SIGTERM', 'log', 'flush', 'exit:0']);
    expect(mockFlushLogs).toHaveBeenCalledTimes(1);
  });

  it('is the last thing before the exit on the immediate way out', () => {
    registerRecordingTeardown();

    tearDownAndExit('server failed to start');

    expect(events.slice(-3)).toEqual(['teardown:server failed to start', 'flush', 'exit:1']);
    expect(mockFlushLogs).toHaveBeenCalledTimes(1);
  });
});

describe('the fatal way out', () => {
  function errno(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
  }

  it('tears down every database and exits 1 on an uncaught exception, with no drain', () => {
    registerShutdownDrain('http server', async () => { events.push('drain'); });
    registerRecordingTeardown();

    handleUncaughtException(new Error('boom'));

    expect(events).toEqual(['teardown:uncaught exception', 'exit:1']);
    expect(log.error).toHaveBeenCalledWith(
      'Uncaught exception, closing the databases and exiting',
      expect.objectContaining({ error: 'boom' }),
    );
  });

  it('tears down and exits 1 on an unhandled rejection', () => {
    registerRecordingTeardown();

    handleUnhandledRejection(new Error('nobody caught me'));

    expect(events).toEqual(['teardown:unhandled rejection', 'exit:1']);
  });

  it('keeps running when a browser hangs up mid-request', () => {
    registerRecordingTeardown();

    handleUncaughtException(errno('aborted', 'ECONNRESET'));

    expect(events).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      'Client hung up mid-request (recovered, server kept alive)',
      { error: 'aborted', code: 'ECONNRESET' },
    );
  });

  it('keeps running on a transient network rejection', () => {
    registerRecordingTeardown();

    handleUnhandledRejection(errno('socket hang up', 'ECONNRESET'));
    handleUnhandledRejection(Object.assign(new TypeError('terminated'), {}));

    expect(events).toEqual([]);
  });

  it('keeps running on a JSON.parse failure from network content', () => {
    registerRecordingTeardown();
    const parseError = new SyntaxError('Unexpected end of JSON input');
    parseError.stack = 'SyntaxError: Unexpected end of JSON input\n    at JSON.parse (<anonymous>)';

    handleUnhandledRejection(parseError);
    handleUncaughtException(parseError);

    expect(events).toEqual([]);
  });
});

describe('installProcessLifecycleHandlers', () => {
  const EVENTS = ['SIGTERM', 'SIGINT', 'SIGHUP', 'uncaughtException', 'unhandledRejection'] as const;
  let before: Map<string, Function[]>;

  beforeEach(() => {
    before = new Map(EVENTS.map((name) => [name, process.listeners(name as NodeJS.Signals)]));
  });

  afterEach(() => {
    for (const name of EVENTS) {
      for (const listener of process.listeners(name as NodeJS.Signals)) {
        if (!before.get(name)?.includes(listener)) {
          process.removeListener(name, listener as (...args: unknown[]) => void);
        }
      }
    }
  });

  const added = (name: (typeof EVENTS)[number]) =>
    process.listeners(name as NodeJS.Signals).length - (before.get(name)?.length ?? 0);

  it('installs one handler for each signal and fatal event, once per process', () => {
    installProcessLifecycleHandlers();
    installProcessLifecycleHandlers();

    for (const name of EVENTS) expect(added(name)).toBe(1);
  });

  it('opens stdout and stderr, which cannot be opened once the terminal has gone', () => {
    const stdout = jest.spyOn(process, 'stdout', 'get');
    const stderr = jest.spyOn(process, 'stderr', 'get');
    try {
      installProcessLifecycleHandlers();
      expect(stdout).toHaveBeenCalled();
      expect(stderr).toHaveBeenCalled();
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it('installs nothing in the job child', () => {
    process.env.QUILLTAP_JOB_CHILD = '1';

    installProcessLifecycleHandlers();

    for (const name of EVENTS) expect(added(name)).toBe(0);
    expect(globalThis.__quilltapProcessLifecycle?.handlersInstalled ?? false).toBe(false);
  });

  it.each(['SIGTERM', 'SIGHUP'] as const)('routes %s into the graceful way out', async (signal) => {
    registerShutdownDrain('http server', async () => { events.push('drain'); });
    registerRecordingTeardown();
    installProcessLifecycleHandlers();
    const [onSignal] = process.listeners(signal).filter((l) => !before.get(signal)?.includes(l));

    (onSignal as (signal: NodeJS.Signals) => void)(signal);
    await flush();

    expect(events).toEqual(['drain', `teardown:${signal}`, 'exit:0']);
  });
});
