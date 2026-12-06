/**
 * @jest-environment node
 *
 * Start-up holds the instance lock from before the encryption conversion, the
 * daily optimize and the migrations until the SQLite backend connects and
 * registers its own teardown. A stop signal in that window — a long migration
 * after an upgrade — found no teardown registered: the process logged
 * "nothing to close" and exited with the lock file in place and the migration
 * connection open. Start-up now registers a provisional teardown the moment it
 * claims the lock, and the backend's registration replaces it.
 */

import { registerStartupTeardown } from '@/lib/startup/startup-teardown';
import {
  registerDatabaseTeardown,
  shutDownGracefully,
  tearDownAndExit,
} from '@/lib/process-lifecycle';
import { closeSQLite } from '@/migrations/lib/database-utils';
import {
  registerInstanceLockShutdownHandler,
  releaseActiveInstanceLock,
} from '@/lib/database/backends/sqlite/instance-lock';

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});
jest.mock('@/migrations/lib/database-utils', () => ({ closeSQLite: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  registerInstanceLockShutdownHandler: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
}));
// The real lifecycle, except that it must not hang real signal handlers on the
// Jest worker.
jest.mock('@/lib/process-lifecycle', () => ({
  ...jest.requireActual('@/lib/process-lifecycle'),
  installProcessLifecycleHandlers: jest.fn(),
}));

const events: string[] = [];
let exitSpy: jest.SpyInstance;

beforeEach(() => {
  events.length = 0;
  globalThis.__quilltapProcessLifecycle = undefined;
  jest.mocked(closeSQLite).mockReset().mockImplementation(() => { events.push('close migration connection'); });
  jest.mocked(releaseActiveInstanceLock).mockReset().mockImplementation(() => { events.push('release lock'); });
  jest.mocked(registerInstanceLockShutdownHandler).mockReset();
  exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    events.push(`exit:${code}`);
  }) as never);
});

afterEach(() => {
  exitSpy.mockRestore();
  globalThis.__quilltapProcessLifecycle = undefined;
});

describe('start-up’s provisional teardown', () => {
  it('closes the migration connection and releases the lock on a stop signal before the backend connects', async () => {
    registerStartupTeardown();

    await shutDownGracefully('SIGTERM');

    expect(events).toEqual(['close migration connection', 'release lock', 'exit:0']);
  });

  it('runs the same way on a start-up failure that must not serve', () => {
    registerStartupTeardown();

    tearDownAndExit('migrations failed');

    expect(events).toEqual(['close migration connection', 'release lock', 'exit:1']);
  });

  it('still releases the lock when closing the migration connection throws', () => {
    jest.mocked(closeSQLite).mockImplementation(() => { throw new Error('disk gone'); });
    registerStartupTeardown();

    tearDownAndExit('uncaught exception');

    expect(events).toEqual(['release lock', 'exit:1']);
  });

  it('points a lost lock at the same tear-down-and-exit', () => {
    registerStartupTeardown();
    const [handler] = jest.mocked(registerInstanceLockShutdownHandler).mock.calls[0];

    handler();

    expect(events).toEqual(['close migration connection', 'release lock', 'exit:1']);
  });

  it('never displaces a teardown the backend already registered (start-up again after an unlock)', () => {
    registerDatabaseTeardown((reason) => { events.push(`backend closeAll:${reason}`); });
    registerStartupTeardown();

    tearDownAndExit('migrations failed');

    expect(events).toEqual(['backend closeAll:migrations failed', 'exit:1']);
  });

  it('gives way to the backend’s teardown once the backend connects', async () => {
    registerStartupTeardown();
    registerDatabaseTeardown((reason) => { events.push(`backend closeAll:${reason}`); });

    await shutDownGracefully('SIGINT');

    expect(events).toEqual(['backend closeAll:SIGINT', 'exit:0']);
  });
});
