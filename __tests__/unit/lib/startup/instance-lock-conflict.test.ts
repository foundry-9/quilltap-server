/**
 * How an instance-lock refusal is reported, wherever the lock is taken.
 *
 * Two defects meet here:
 *   - The backend logged the lock record's holder fields for every refusal.
 *     For an unreadable or half-written lock file those are placeholders (PID
 *     0, an "unknown" host), so the log named a holder that did not exist and
 *     never said what was wrong. It now logs the kind and the error's message.
 *   - On a cold start the first acquisition is the migration layer's (the
 *     version guard, then migrations), which logged and rethrew: the version
 *     guard swallowed it, migrations retried for ten seconds and exited, and
 *     the "Database In Use" screen never appeared. Start-up now claims the
 *     lock first and stops, server up, with the conflict recorded.
 */

import {
  acquireInstanceLockOrReport,
  claimInstanceLockForStartup,
  INCOMPLETE_LOCK_WAIT_MS,
  reportInstanceLockConflict,
} from '@/lib/startup/instance-lock-conflict';
import {
  acquireInstanceLock,
  CORRUPT_LOCK_SETTLE_MS,
  InstanceLockError,
} from '@/lib/database/backends/sqlite/instance-lock';
import { startupState } from '@/lib/startup/startup-state';
import { getInstanceLockPath } from '@/lib/paths';

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { child: jest.fn(() => log) }, moduleLog: log };
});
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => {
  class MockInstanceLockError extends Error {
    constructor(
      message: string,
      public readonly lockInfo: Record<string, unknown>,
      public readonly lockPath: string,
      public readonly kind: string = 'held',
    ) {
      super(message);
      this.name = 'InstanceLockError';
    }
  }
  return { acquireInstanceLock: jest.fn(), InstanceLockError: MockInstanceLockError, CORRUPT_LOCK_SETTLE_MS: 5_000 };
});
jest.mock('@/lib/paths', () => ({ getInstanceLockPath: jest.fn(() => '/data/quilltap.lock') }));
// jest.setup.ts stubs startup-state globally; these tests read the real one.
jest.mock('@/lib/startup/startup-state', () => jest.requireActual('@/lib/startup/startup-state'));

/** The module logger the subject logs through (one object for every child). */
const mockLog = (jest.requireMock('@/lib/logger') as { moduleLog: Record<'debug' | 'info' | 'warn' | 'error', jest.Mock> })
  .moduleLog;

const LOCK_PATH = '/data/quilltap.lock';
const placeholder = {
  pid: 0,
  hostname: 'unknown (lock file could not be read)',
  startedAt: '2026-06-01T12:00:00.000Z',
  lastHeartbeat: '2026-06-01T12:00:00.000Z',
  environment: 'local',
  processTitle: '',
  processArgv0: '',
  history: [],
};
const holder = { ...placeholder, pid: 4242, hostname: 'Mac', environment: 'electron' };

function refusal(kind: 'held' | 'unreadable' | 'incomplete', message: string) {
  return new InstanceLockError(message, (kind === 'held' ? holder : placeholder) as never, LOCK_PATH, kind);
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(jest.requireMock('@/lib/logger').logger.child).mockReturnValue(mockLog);
  jest.mocked(getInstanceLockPath).mockReturnValue(LOCK_PATH);
  startupState.reset();
});

describe('reportInstanceLockConflict', () => {
  it('names the holder of a held lock', () => {
    reportInstanceLockConflict(refusal('held', 'Another Quilltap instance is already using this database.'), 'run migrations');

    expect(mockLog.error.mock.calls).toEqual([[
      'Cannot run migrations: another instance holds the database lock',
      {
        kind: 'held',
        conflictPid: 4242,
        conflictHostname: 'Mac',
        conflictStartedAt: '2026-06-01T12:00:00.000Z',
        conflictEnvironment: 'electron',
        lockPath: LOCK_PATH,
      },
    ]]);
    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'held', pid: 4242 });
    expect(startupState.getPhase()).toBe('failed');
  });

  it.each(['unreadable', 'incomplete'] as const)(
    'logs the kind and the reason of an %s lock file, never placeholder holder facts',
    (kind) => {
      const message = `The instance lock file at ${LOCK_PATH} is ${kind}`;

      reportInstanceLockConflict(refusal(kind, message), 'open the database');

      expect(mockLog.error.mock.calls).toEqual([[
        `Cannot open the database: the instance lock file is ${kind}`,
        { kind, message, lockPath: LOCK_PATH },
      ]]);
      expect(startupState.getInstanceLockConflict()).toMatchObject({ kind, message });
      expect(startupState.getStats().error).toBe(message);
    },
  );

  it('never throws, even when the startup state cannot take the conflict', () => {
    const spy = jest.spyOn(startupState, 'setInstanceLockConflict').mockImplementation(() => {
      throw new Error('no state');
    });
    try {
      expect(() => reportInstanceLockConflict(refusal('held', 'held'), 'start')).not.toThrow();
      expect(mockLog.debug).toHaveBeenCalledWith(
        'Could not record the instance-lock conflict in the startup state',
        { error: 'no state' },
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('acquireInstanceLockOrReport', () => {
  it('takes the lock', () => {
    acquireInstanceLockOrReport(LOCK_PATH, 'open the database');

    expect(acquireInstanceLock).toHaveBeenCalledWith(LOCK_PATH);
    expect(startupState.getInstanceLockConflict()).toBeNull();
  });

  it('reports a refusal for the lock-conflict screen and rethrows it', () => {
    const error = refusal('held', 'Another Quilltap instance is already using this database.');
    jest.mocked(acquireInstanceLock).mockImplementationOnce(() => {
      throw error;
    });

    expect(() => acquireInstanceLockOrReport(LOCK_PATH, 'run migrations')).toThrow(error);

    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'held', pid: 4242 });
    expect(mockLog.error).toHaveBeenCalledWith(
      'Cannot run migrations: another instance holds the database lock',
      expect.objectContaining({ conflictPid: 4242 }),
    );
  });

  it('rethrows any other failure without reporting a conflict', () => {
    jest.mocked(acquireInstanceLock).mockImplementationOnce(() => {
      throw new Error('EROFS: read-only file system');
    });

    expect(() => acquireInstanceLockOrReport(LOCK_PATH, 'open the database')).toThrow('EROFS');
    expect(startupState.getInstanceLockConflict()).toBeNull();
    expect(mockLog.error).not.toHaveBeenCalled();
  });
});

describe('claimInstanceLockForStartup', () => {
  it('waits on a half-written lock file longer than the lock’s settle window', () => {
    expect(INCOMPLETE_LOCK_WAIT_MS).toBeGreaterThan(CORRUPT_LOCK_SETTLE_MS);
  });

  it('takes the lock and says so', async () => {
    await expect(claimInstanceLockForStartup()).resolves.toBe(true);

    expect(acquireInstanceLock).toHaveBeenCalledWith(LOCK_PATH);
    expect(startupState.getInstanceLockConflict()).toBeNull();
  });

  it('reports a refusal for the lock-conflict screen and tells start-up to stop', async () => {
    const error = refusal('held', 'Another Quilltap instance is already using this database.');
    jest.mocked(acquireInstanceLock).mockImplementationOnce(() => {
      throw error;
    });

    await expect(claimInstanceLockForStartup()).resolves.toBe(false);

    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'held', pid: 4242, lockPath: LOCK_PATH });
    expect(startupState.getStats().error).toBe('Database locked by another instance (PID 4242, electron)');
    expect(mockLog.error).toHaveBeenCalledWith(
      'Cannot start: another instance holds the database lock',
      expect.objectContaining({ conflictPid: 4242 }),
    );
  });

  it('waits out a half-written lock file, then claims it once it settles', async () => {
    // The migration layer's ten seconds of retries used to ride this out; a
    // crash's leftover is claimable once it has sat for five seconds.
    jest.mocked(acquireInstanceLock)
      .mockImplementationOnce(() => { throw refusal('incomplete', 'half-written'); })
      .mockImplementationOnce(() => { throw refusal('incomplete', 'half-written'); });

    await expect(claimInstanceLockForStartup({ waitMs: 1_000, retryMs: 1 })).resolves.toBe(true);

    expect(acquireInstanceLock).toHaveBeenCalledTimes(3);
    expect(startupState.getInstanceLockConflict()).toBeNull();
  });

  it('reports a half-written lock file that never settles', async () => {
    jest.mocked(acquireInstanceLock).mockImplementation(() => {
      throw refusal('incomplete', 'still half-written');
    });

    await expect(claimInstanceLockForStartup({ waitMs: 20, retryMs: 5 })).resolves.toBe(false);

    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'incomplete', message: 'still half-written' });
  });

  it('does not wait on an unreadable lock file: nothing will change it', async () => {
    jest.mocked(acquireInstanceLock).mockImplementationOnce(() => {
      throw refusal('unreadable', 'EACCES on the lock file');
    });

    await expect(claimInstanceLockForStartup({ waitMs: 60_000, retryMs: 60_000 })).resolves.toBe(false);

    expect(acquireInstanceLock).toHaveBeenCalledTimes(1);
    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'unreadable' });
  });

  it('lets any other failure through to start-up’s fatal-error path', async () => {
    jest.mocked(acquireInstanceLock).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    await expect(claimInstanceLockForStartup()).rejects.toThrow('EACCES: permission denied');
    expect(startupState.getInstanceLockConflict()).toBeNull();
  });
});
