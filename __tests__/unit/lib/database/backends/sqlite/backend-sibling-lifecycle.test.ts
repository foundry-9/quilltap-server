/**
 * `SQLiteBackend.connect()` and `disconnect()` bring the two sibling
 * databases — the LLM logs and the mount index — up and down beside the main
 * one. This suite pins the choreography with every collaborator stubbed:
 *
 *   - the order: LLM logs before the mount index, on the way up and on the
 *     way down, and both before the main database closes;
 *   - failure policy: opening the main database throws, a sibling never does
 *     — it is logged and the other sibling still gets its turn; no close ever
 *     throws, and the instance lock is released whatever came before it;
 *   - the log lines an operator sees when a sibling fails;
 *   - that the job child only opens the databases: none of the parent's
 *     upkeep (integrity checks, checkpoints, backups, retention) and no
 *     process teardown runs there (#404);
 *   - that the process teardown is this backend's own close, in the same
 *     order as `disconnect()`, and leaves nothing to reopen (#411);
 *   - that a suspend (`disconnect({ keepInstanceLock: true })`) closes the
 *     same databases in the same order and does NOT release the instance
 *     lock, while a plain `disconnect()` and the teardown still do (#422).
 */

import { SQLiteBackend } from '@/lib/database/backends/sqlite/backend';
import { getSQLiteClient, closeSQLiteClient } from '@/lib/database/backends/sqlite/client';
import { runIntegrityCheck, startPeriodicCheckpoints } from '@/lib/database/backends/sqlite/protection';
import {
  createPhysicalBackup,
  createLLMLogsPhysicalBackup,
  createMountIndexPhysicalBackup,
  applyRetentionPolicy,
} from '@/lib/database/backends/sqlite/physical-backup';
import { getLLMLogsSQLiteClient, closeLLMLogsSQLiteClient } from '@/lib/database/backends/sqlite/llm-logs-client';
import {
  runLLMLogsIntegrityCheck,
  startLLMLogsPeriodicCheckpoints,
} from '@/lib/database/backends/sqlite/llm-logs-protection';
import {
  getMountIndexSQLiteClient,
  closeMountIndexSQLiteClient,
} from '@/lib/database/backends/sqlite/mount-index-client';
import {
  runMountIndexIntegrityCheck,
  startMountIndexPeriodicCheckpoints,
} from '@/lib/database/backends/sqlite/mount-index-protection';
import {
  acquireInstanceLock,
  releaseActiveInstanceLock,
  registerInstanceLockShutdownHandler,
} from '@/lib/database/backends/sqlite/instance-lock';
import {
  installProcessLifecycleHandlers,
  registerDatabaseTeardown,
  tearDownAndExit,
} from '@/lib/process-lifecycle';
import { loadLLMLogsConfig, loadMountIndexConfig, type SQLiteConfig } from '@/lib/database/config';
import { logger } from '@/lib/logger';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/database/config', () => ({
  loadSQLiteConfig: jest.fn(),
  loadLLMLogsConfig: jest.fn(),
  loadMountIndexConfig: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getSQLiteClient: jest.fn(),
  closeSQLiteClient: jest.fn(),
  isSQLiteConnected: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  runIntegrityCheck: jest.fn(),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/physical-backup', () => ({
  createPhysicalBackup: jest.fn(),
  createLLMLogsPhysicalBackup: jest.fn(),
  createMountIndexPhysicalBackup: jest.fn(),
  applyRetentionPolicy: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getLLMLogsSQLiteClient: jest.fn(),
  closeLLMLogsSQLiteClient: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  runLLMLogsIntegrityCheck: jest.fn(),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getMountIndexSQLiteClient: jest.fn(),
  closeMountIndexSQLiteClient: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  runMountIndexIntegrityCheck: jest.fn(),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
  CORRUPT_LOCK_SETTLE_MS: 5_000,
}));
jest.mock('@/lib/process-lifecycle', () => ({
  installProcessLifecycleHandlers: jest.fn(),
  registerDatabaseTeardown: jest.fn(),
  tearDownAndExit: jest.fn(),
}));

const MAIN_CONFIG = { path: '/data/quilltap.db' } as SQLiteConfig;
const LLM_LOGS_CONFIG = { path: '/data/quilltap-llm-logs.db' } as SQLiteConfig;
const MOUNT_INDEX_CONFIG = { path: '/data/quilltap-mount-index.db' } as SQLiteConfig;

const mainDb = { name: 'main', open: true };
const llmLogsDb = { name: 'llm-logs' };
const mountIndexDb = { name: 'mount-index' };

/** Each collaborator, by the name it is recorded under. */
const collaborators = {
  acquireInstanceLock: jest.mocked(acquireInstanceLock),
  getSQLiteClient: jest.mocked(getSQLiteClient),
  registerDatabaseTeardown: jest.mocked(registerDatabaseTeardown),
  registerInstanceLockShutdownHandler: jest.mocked(registerInstanceLockShutdownHandler),
  installProcessLifecycleHandlers: jest.mocked(installProcessLifecycleHandlers),
  runIntegrityCheck: jest.mocked(runIntegrityCheck),
  startPeriodicCheckpoints: jest.mocked(startPeriodicCheckpoints),
  createPhysicalBackup: jest.mocked(createPhysicalBackup),
  applyRetentionPolicy: jest.mocked(applyRetentionPolicy),
  loadLLMLogsConfig: jest.mocked(loadLLMLogsConfig),
  getLLMLogsSQLiteClient: jest.mocked(getLLMLogsSQLiteClient),
  runLLMLogsIntegrityCheck: jest.mocked(runLLMLogsIntegrityCheck),
  startLLMLogsPeriodicCheckpoints: jest.mocked(startLLMLogsPeriodicCheckpoints),
  createLLMLogsPhysicalBackup: jest.mocked(createLLMLogsPhysicalBackup),
  loadMountIndexConfig: jest.mocked(loadMountIndexConfig),
  getMountIndexSQLiteClient: jest.mocked(getMountIndexSQLiteClient),
  runMountIndexIntegrityCheck: jest.mocked(runMountIndexIntegrityCheck),
  startMountIndexPeriodicCheckpoints: jest.mocked(startMountIndexPeriodicCheckpoints),
  createMountIndexPhysicalBackup: jest.mocked(createMountIndexPhysicalBackup),
  closeLLMLogsSQLiteClient: jest.mocked(closeLLMLogsSQLiteClient),
  closeMountIndexSQLiteClient: jest.mocked(closeMountIndexSQLiteClient),
  closeSQLiteClient: jest.mocked(closeSQLiteClient),
  releaseActiveInstanceLock: jest.mocked(releaseActiveInstanceLock),
} as unknown as Record<string, jest.Mock>;

/** What each collaborator answers when nothing is wrong. */
const healthyAnswers: Record<string, unknown> = {
  getSQLiteClient: mainDb,
  runIntegrityCheck: true,
  createPhysicalBackup: Promise.resolve(null),
  applyRetentionPolicy: Promise.resolve(),
  loadLLMLogsConfig: LLM_LOGS_CONFIG,
  getLLMLogsSQLiteClient: llmLogsDb,
  runLLMLogsIntegrityCheck: true,
  createLLMLogsPhysicalBackup: Promise.resolve(null),
  loadMountIndexConfig: MOUNT_INDEX_CONFIG,
  getMountIndexSQLiteClient: mountIndexDb,
  runMountIndexIntegrityCheck: true,
  createMountIndexPhysicalBackup: Promise.resolve(null),
  closeLLMLogsSQLiteClient: true,
  closeMountIndexSQLiteClient: true,
  closeSQLiteClient: true,
};

const calls: string[] = [];

function record(name: string, behaviour: () => unknown = () => healthyAnswers[name]) {
  collaborators[name].mockImplementation(() => {
    calls.push(name);
    return behaviour();
  });
}

const CONNECT_SEQUENCE = [
  'acquireInstanceLock',
  'getSQLiteClient',
  'registerDatabaseTeardown',
  'registerInstanceLockShutdownHandler',
  'installProcessLifecycleHandlers',
  'runIntegrityCheck',
  'startPeriodicCheckpoints',
  'createPhysicalBackup',
  'loadLLMLogsConfig',
  'getLLMLogsSQLiteClient',
  'runLLMLogsIntegrityCheck',
  'startLLMLogsPeriodicCheckpoints',
  'createLLMLogsPhysicalBackup',
  'loadMountIndexConfig',
  'getMountIndexSQLiteClient',
  'runMountIndexIntegrityCheck',
  'startMountIndexPeriodicCheckpoints',
  'createMountIndexPhysicalBackup',
];

const LLM_LOGS_STEPS = CONNECT_SEQUENCE.slice(8, 13);
const MOUNT_INDEX_STEPS = CONNECT_SEQUENCE.slice(13, 18);

/**
 * The job child's whole connect: open main and the two siblings, nothing
 * else. (The lock call is a no-op there; the lock module decides that.)
 */
const CHILD_CONNECT_SEQUENCE = [
  'acquireInstanceLock',
  'getSQLiteClient',
  'loadLLMLogsConfig',
  'getLLMLogsSQLiteClient',
  'loadMountIndexConfig',
  'getMountIndexSQLiteClient',
];

/** Let the fire-and-forget backup promises settle. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The synchronous part of `connect()`. Retention is chained onto the main
 * backup's promise, so when it lands relative to `connect()` returning is a
 * matter of microtask timing, not of the choreography under test.
 */
const connectCalls = () => calls.filter((name) => name !== 'applyRetentionPolicy');

const mockError = jest.mocked(logger.error);
const mockInfo = jest.mocked(logger.info);

let savedJobChild: string | undefined;

beforeEach(() => {
  jest.resetAllMocks();
  calls.length = 0;
  for (const name of Object.keys(collaborators)) record(name);
  savedJobChild = process.env.QUILLTAP_JOB_CHILD;
  delete process.env.QUILLTAP_JOB_CHILD;
});

afterEach(() => {
  if (savedJobChild === undefined) delete process.env.QUILLTAP_JOB_CHILD;
  else process.env.QUILLTAP_JOB_CHILD = savedJobChild;
});

describe('SQLiteBackend.connect — the sibling databases', () => {
  it('opens main, then the LLM logs, then the mount index, each fully before the next', async () => {
    const backend = new SQLiteBackend(MAIN_CONFIG);

    await backend.connect();
    await settle();

    expect(calls).toEqual([...CONNECT_SEQUENCE, 'applyRetentionPolicy']);
    expect(backend.state).toBe('connected');
    expect(mockError).not.toHaveBeenCalled();
    expect(mockInfo).toHaveBeenLastCalledWith('SQLite backend connected', { path: MAIN_CONFIG.path });
  });

  it('hands each sibling its own config and its own handle', async () => {
    await new SQLiteBackend(MAIN_CONFIG).connect();

    expect(collaborators.getLLMLogsSQLiteClient.mock.calls).toEqual([[LLM_LOGS_CONFIG]]);
    expect(collaborators.runLLMLogsIntegrityCheck.mock.calls).toEqual([[llmLogsDb]]);
    expect(collaborators.startLLMLogsPeriodicCheckpoints.mock.calls).toEqual([[llmLogsDb]]);
    expect(collaborators.createLLMLogsPhysicalBackup.mock.calls).toEqual([[llmLogsDb]]);

    expect(collaborators.getMountIndexSQLiteClient.mock.calls).toEqual([[MOUNT_INDEX_CONFIG]]);
    expect(collaborators.runMountIndexIntegrityCheck.mock.calls).toEqual([[mountIndexDb]]);
    expect(collaborators.startMountIndexPeriodicCheckpoints.mock.calls).toEqual([[mountIndexDb]]);
    expect(collaborators.createMountIndexPhysicalBackup.mock.calls).toEqual([[mountIndexDb]]);
  });

  it('only opens the databases in the job child: no upkeep, no backups, no teardown (#404)', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    const backend = new SQLiteBackend(MAIN_CONFIG);

    await backend.connect();
    await settle();

    expect(calls).toEqual(CHILD_CONNECT_SEQUENCE);
    expect(backend.state).toBe('connected');
    expect(collaborators.getLLMLogsSQLiteClient.mock.calls).toEqual([[LLM_LOGS_CONFIG]]);
    expect(collaborators.getMountIndexSQLiteClient.mock.calls).toEqual([[MOUNT_INDEX_CONFIG]]);
    expect(mockError).not.toHaveBeenCalled();
    expect(mockInfo).toHaveBeenLastCalledWith('SQLite backend connected read-only in the job child', {
      path: MAIN_CONFIG.path,
    });
  });

  it('carries on past a sibling that fails to open in the job child', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    record('getLLMLogsSQLiteClient', () => {
      throw new Error('sibling trouble');
    });

    await new SQLiteBackend(MAIN_CONFIG).connect();

    expect(calls).toEqual(CHILD_CONNECT_SEQUENCE);
    expect(mockError.mock.calls).toEqual([
      ['Failed to initialize LLM logs database — logs will be unavailable', { error: 'sibling trouble' }],
    ]);
  });

  it('does not connect twice', async () => {
    const backend = new SQLiteBackend(MAIN_CONFIG);
    await backend.connect();
    calls.length = 0;

    await backend.connect();

    expect(calls).toEqual([]);
  });

  describe.each([
    {
      name: 'LLM logs',
      steps: LLM_LOGS_STEPS,
      otherSteps: MOUNT_INDEX_STEPS,
      initFailed: 'Failed to initialize LLM logs database — logs will be unavailable',
      backupFailed: 'LLM logs startup physical backup failed',
    },
    {
      name: 'mount index',
      steps: MOUNT_INDEX_STEPS,
      otherSteps: LLM_LOGS_STEPS,
      initFailed: 'Failed to initialize mount index database — document mounts will be unavailable',
      backupFailed: 'Mount index startup physical backup failed',
    },
  ])('when the $name is in trouble', ({ steps, otherSteps, initFailed, backupFailed }) => {
    const [loadConfig, open, integrityCheck, startCheckpoints, backup] = steps;

    it('skips the rest of its steps, quietly, when it opens degraded', async () => {
      record(open, () => null);
      const backend = new SQLiteBackend(MAIN_CONFIG);

      await expect(backend.connect()).resolves.toBeUndefined();

      expect(connectCalls()).toEqual(
        CONNECT_SEQUENCE.filter((name) => ![integrityCheck, startCheckpoints, backup].includes(name)),
      );
      expect(mockError).not.toHaveBeenCalled();
      expect(backend.state).toBe('connected');
    });

    it.each([
      ['its config cannot be loaded', loadConfig, [open, integrityCheck, startCheckpoints, backup]],
      ['opening it throws', open, [integrityCheck, startCheckpoints, backup]],
      ['its integrity check throws', integrityCheck, [startCheckpoints, backup]],
      ['starting its checkpoints throws', startCheckpoints, [backup]],
      ['starting its backup throws', backup, []],
    ])('logs and carries on when %s', async (_what, failingStep, skipped) => {
      record(failingStep, () => {
        throw new Error('sibling trouble');
      });
      const backend = new SQLiteBackend(MAIN_CONFIG);

      await expect(backend.connect()).resolves.toBeUndefined();

      expect(connectCalls()).toEqual(CONNECT_SEQUENCE.filter((name) => !skipped.includes(name)));
      for (const step of otherSteps) expect(calls).toContain(step);
      expect(mockError.mock.calls).toEqual([[initFailed, { error: 'sibling trouble' }]]);
      expect(backend.state).toBe('connected');
    });

    it('logs a backup that fails later, without disturbing anything', async () => {
      record(backup, () => Promise.reject(new Error('disk full')));
      const backend = new SQLiteBackend(MAIN_CONFIG);

      await backend.connect();
      await settle();

      expect(calls).toEqual([...CONNECT_SEQUENCE, 'applyRetentionPolicy']);
      expect(mockError.mock.calls).toEqual([[backupFailed, { error: 'disk full' }]]);
      expect(backend.state).toBe('connected');
    });
  });

  it('throws, and touches no sibling, when the main database cannot be opened', async () => {
    record('getSQLiteClient', () => {
      throw new Error('file is not a database');
    });
    const backend = new SQLiteBackend(MAIN_CONFIG);

    await expect(backend.connect()).rejects.toThrow('file is not a database');

    expect(calls).toEqual(['acquireInstanceLock', 'getSQLiteClient']);
    expect(backend.state).toBe('error');
    expect(mockError.mock.calls).toEqual([
      ['Failed to connect SQLite backend', { error: 'file is not a database' }],
    ]);
  });
});

describe('SQLiteBackend.disconnect — the sibling databases', () => {
  const DISCONNECT_SEQUENCE = [
    'closeLLMLogsSQLiteClient',
    'closeMountIndexSQLiteClient',
    'closeSQLiteClient',
    'releaseActiveInstanceLock',
  ];

  async function connected(): Promise<SQLiteBackend> {
    const backend = new SQLiteBackend(MAIN_CONFIG);
    await backend.connect();
    await settle();
    calls.length = 0;
    jest.mocked(logger.info).mockClear();
    return backend;
  }

  it('closes the LLM logs, then the mount index, then main, then lets go of the lock', async () => {
    const backend = await connected();

    await expect(backend.disconnect()).resolves.toEqual({ closeFailures: [] });

    expect(calls).toEqual(DISCONNECT_SEQUENCE);
    expect(backend.state).toBe('disconnected');
    expect(mockError).not.toHaveBeenCalled();
    expect(jest.mocked(logger.warn)).not.toHaveBeenCalled();
    expect(mockInfo.mock.calls).toEqual([
      ['SQLite backend disconnected', { closeFailures: [], keepInstanceLock: false }],
    ]);
  });

  describe('for a suspend (#422)', () => {
    // A suspend closes the databases in a process that keeps running: a
    // locked instance, first-run encryption. Releasing the lock there let a
    // second Quilltap claim the data directory beside the first.
    const SUSPEND_SEQUENCE = DISCONNECT_SEQUENCE.filter((step) => step !== 'releaseActiveInstanceLock');

    it('closes all three databases in the same order and keeps the instance lock', async () => {
      const backend = await connected();

      await expect(backend.disconnect({ keepInstanceLock: true })).resolves.toEqual({ closeFailures: [] });

      expect(calls).toEqual(SUSPEND_SEQUENCE);
      expect(releaseActiveInstanceLock).not.toHaveBeenCalled();
      expect(backend.state).toBe('disconnected');
      expect(mockError).not.toHaveBeenCalled();
      expect(mockInfo.mock.calls).toEqual([
        ['SQLite backend disconnected', { closeFailures: [], keepInstanceLock: true }],
      ]);
    });

    it('keeps the lock even when a close fails', async () => {
      const backend = await connected();
      record('closeSQLiteClient', () => {
        throw new Error('main close trouble');
      });

      await expect(backend.disconnect({ keepInstanceLock: true })).resolves.toEqual({ closeFailures: ['main'] });

      expect(calls).toEqual(SUSPEND_SEQUENCE);
      expect(releaseActiveInstanceLock).not.toHaveBeenCalled();
    });

    it('takes the lock again on the connect that follows, as a re-entry of its own record', async () => {
      const backend = await connected();
      await backend.disconnect({ keepInstanceLock: true });
      calls.length = 0;

      await backend.connect();

      expect(connectCalls()[0]).toBe('acquireInstanceLock');
      expect(backend.state).toBe('connected');
    });

    it('still releases the lock when the process is torn down while suspended', async () => {
      const backend = await connected();
      const teardown = jest.mocked(registerDatabaseTeardown).mock.calls[0][0];
      await backend.disconnect({ keepInstanceLock: true });
      calls.length = 0;

      teardown('SIGTERM');

      expect(calls).toEqual(DISCONNECT_SEQUENCE);
      expect(releaseActiveInstanceLock).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['closeLLMLogsSQLiteClient', 'LLM logs'],
    ['closeMountIndexSQLiteClient', 'mount index'],
    ['closeSQLiteClient', 'main'],
  ])('names the database when %s reports a failed close', async (failingStep, name) => {
    const backend = await connected();
    record(failingStep, () => false);

    await expect(backend.disconnect()).resolves.toEqual({ closeFailures: [name] });

    // Every step still runs; the lock is released all the same.
    expect(calls).toEqual(DISCONNECT_SEQUENCE);
    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith('Some SQLite databases did not close cleanly', {
      reason: 'disconnect',
      closeFailures: [name],
    });
  });

  it.each([
    ['closeLLMLogsSQLiteClient', 'Error closing LLM logs database'],
    ['closeMountIndexSQLiteClient', 'Error closing mount index database'],
  ])('logs and carries on when %s throws', async (failingStep, message) => {
    const backend = await connected();
    record(failingStep, () => {
      throw new Error('close trouble');
    });

    await expect(backend.disconnect()).resolves.toEqual({
      closeFailures: [failingStep === 'closeLLMLogsSQLiteClient' ? 'LLM logs' : 'mount index'],
    });

    expect(calls).toEqual(DISCONNECT_SEQUENCE);
    expect(mockError.mock.calls).toEqual([[message, { reason: 'disconnect', error: 'close trouble' }]]);
    expect(backend.state).toBe('disconnected');
  });

  it('still releases the lock when the main database close throws', async () => {
    const backend = await connected();
    record('closeSQLiteClient', () => {
      throw new Error('main close trouble');
    });

    await expect(backend.disconnect()).resolves.toEqual({ closeFailures: ['main'] });

    expect(calls).toEqual(DISCONNECT_SEQUENCE);
    expect(mockError.mock.calls).toEqual([
      ['Error closing the main database', { reason: 'disconnect', error: 'main close trouble' }],
    ]);
    expect(backend.state).toBe('disconnected');
  });
});

describe('SQLiteBackend — the process teardown (#411)', () => {
  const TEARDOWN_SEQUENCE = [
    'closeLLMLogsSQLiteClient',
    'closeMountIndexSQLiteClient',
    'closeSQLiteClient',
    'releaseActiveInstanceLock',
  ];

  /** Connect, then hand back the teardown `connect()` registered. */
  async function connectedTeardown(): Promise<{ backend: SQLiteBackend; teardown: (reason: string) => void }> {
    const backend = new SQLiteBackend(MAIN_CONFIG);
    await backend.connect();
    await settle();
    calls.length = 0;
    jest.mocked(logger.info).mockClear();
    const registered = jest.mocked(registerDatabaseTeardown).mock.calls;
    expect(registered).toHaveLength(1);
    return { backend, teardown: registered[0][0] };
  }

  it('registers its own close as the teardown, before any upkeep starts', async () => {
    await new SQLiteBackend(MAIN_CONFIG).connect();

    expect(registerDatabaseTeardown).toHaveBeenCalledTimes(1);
    expect(installProcessLifecycleHandlers).toHaveBeenCalledTimes(1);
    expect(calls.indexOf('registerDatabaseTeardown')).toBeLessThan(calls.indexOf('runIntegrityCheck'));
  });

  it('closes in the same order as disconnect(): the LLM logs, the mount index, main, then the lock', async () => {
    const { backend, teardown } = await connectedTeardown();

    teardown('SIGTERM');

    expect(calls).toEqual(TEARDOWN_SEQUENCE);
    expect(backend.state).toBe('disconnected');
    expect(mockError).not.toHaveBeenCalled();
  });

  it('releases the lock even when closing the main database throws', async () => {
    const { teardown } = await connectedTeardown();
    record('closeSQLiteClient', () => {
      throw new Error('main close trouble');
    });

    expect(() => teardown('SIGTERM')).not.toThrow();

    expect(calls).toEqual(TEARDOWN_SEQUENCE);
    expect(releaseActiveInstanceLock).toHaveBeenCalledTimes(1);
    expect(mockError.mock.calls).toEqual([
      ['Error closing the main database', { reason: 'SIGTERM', error: 'main close trouble' }],
    ]);
  });

  it.each([
    ['closeLLMLogsSQLiteClient', 'Error closing LLM logs database'],
    ['closeMountIndexSQLiteClient', 'Error closing mount index database'],
  ])('closes the rest and releases the lock when %s throws', async (failingStep, message) => {
    const { teardown } = await connectedTeardown();
    record(failingStep, () => {
      throw new Error('close trouble');
    });

    expect(() => teardown('uncaught exception')).not.toThrow();

    expect(calls).toEqual(TEARDOWN_SEQUENCE);
    expect(mockError.mock.calls).toEqual([[message, { reason: 'uncaught exception', error: 'close trouble' }]]);
  });

  it('does not reopen the main database once torn down', async () => {
    const { backend, teardown } = await connectedTeardown();
    teardown('SIGTERM');
    calls.length = 0;
    jest.mocked(getSQLiteClient).mockClear();
    // The handle the backend held is shut, as the real close leaves it.
    mainDb.open = false;

    try {
      expect(() => backend.getCollection('characters')).toThrow('SQLite backend not connected');
      await expect(backend.rawQuery('SELECT 1')).rejects.toThrow('SQLite backend not connected');
      expect(getSQLiteClient).not.toHaveBeenCalled();
      expect(jest.mocked(logger.warn)).not.toHaveBeenCalledWith(
        'SQLite handle was closed out-of-band — reopening',
        expect.anything(),
      );
    } finally {
      mainDb.open = true;
    }
  });

  it('points the instance-lock heartbeat’s lock-loss exit at the lifecycle’s tear-down-and-exit', async () => {
    await new SQLiteBackend(MAIN_CONFIG).connect();

    const [handler] = jest.mocked(registerInstanceLockShutdownHandler).mock.calls[0];
    handler();

    expect(tearDownAndExit).toHaveBeenCalledWith('instance lock lost');
  });
});
