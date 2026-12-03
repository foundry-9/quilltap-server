/**
 * What `SQLiteBackend.connect()` tells the lock-conflict screen when the
 * instance lock refuses it.
 *
 * It passed only the lock record's holder fields, which for an unreadable or
 * half-written lock file are placeholders (PID 0, "unknown" host, "now"), so
 * the screen reported a holder that did not exist and never the reason (#410).
 * The error's kind and message now travel with it.
 *
 * Guards: lib/database/backends/sqlite/backend.ts (its acquireInstanceLockOrReport call)
 */

import { SQLiteBackend } from '@/lib/database/backends/sqlite/backend';
import { acquireInstanceLock, InstanceLockError } from '@/lib/database/backends/sqlite/instance-lock';
import { startupState } from '@/lib/startup/startup-state';
import type { SQLiteConfig } from '@/lib/database/config';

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
  setupSQLiteShutdownHandlers: jest.fn(),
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
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => {
  class MockInstanceLockError extends Error {
    constructor(
      message: string,
      public readonly lockInfo: Record<string, unknown>,
      public readonly lockPath: string,
      public readonly kind: string = 'held'
    ) {
      super(message);
      this.name = 'InstanceLockError';
    }
  }
  return {
    acquireInstanceLock: jest.fn(),
    releaseActiveInstanceLock: jest.fn(),
    InstanceLockError: MockInstanceLockError,
    CORRUPT_LOCK_SETTLE_MS: 5_000,
  };
});
// jest.setup.ts stubs startup-state globally; this suite reads what the
// backend wrote into the real one.
jest.mock('@/lib/startup/startup-state', () => jest.requireActual('@/lib/startup/startup-state'));
jest.mock('@/lib/paths', () => ({
  getInstanceLockPath: jest.fn(() => '/data/quilltap.lock'),
}));

const MAIN_CONFIG = { path: '/data/quilltap.db' } as SQLiteConfig;

const placeholderInfo = {
  pid: 0,
  hostname: 'unknown (lock file could not be read)',
  startedAt: '2026-06-01T12:00:00.000Z',
  lastHeartbeat: '2026-06-01T12:00:00.000Z',
  environment: 'local',
  processTitle: '',
  processArgv0: '',
  history: [],
};

async function connectRefusedWith(error: Error): Promise<void> {
  jest.mocked(acquireInstanceLock).mockImplementation(() => {
    throw error;
  });
  await expect(new SQLiteBackend(MAIN_CONFIG).connect()).rejects.toBe(error);
}

describe('SQLiteBackend.connect() and the lock-conflict screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    startupState.reset();
  });

  it('passes the kind and the reason of an unreadable lock file, not just its placeholders', async () => {
    const message = 'The instance lock file at /data/quilltap.lock could not be read (EACCES: permission denied)';

    await connectRefusedWith(
      new InstanceLockError(message, placeholderInfo as never, '/data/quilltap.lock', 'unreadable')
    );

    expect(startupState.getInstanceLockConflict()).toEqual({
      kind: 'unreadable',
      message,
      pid: 0,
      hostname: 'unknown (lock file could not be read)',
      environment: 'local',
      startedAt: '2026-06-01T12:00:00.000Z',
      lockPath: '/data/quilltap.lock',
    });
    expect(startupState.getStats().error).toBe(message);
  });

  it('passes a held lock\'s holder along with its kind', async () => {
    const holder = { ...placeholderInfo, pid: 4242, hostname: 'Mac', environment: 'electron' };

    await connectRefusedWith(
      new InstanceLockError('Another Quilltap instance is already using this database.', holder as never, '/data/quilltap.lock', 'held')
    );

    expect(startupState.getInstanceLockConflict()).toMatchObject({ kind: 'held', pid: 4242, hostname: 'Mac' });
    expect(startupState.getStats().error).toBe('Database locked by another instance (PID 4242, electron)');
  });
});
