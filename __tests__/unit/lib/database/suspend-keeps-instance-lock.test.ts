/**
 * @jest-environment node
 *
 * Regression coverage for #422 — locking an instance gave up the instance
 * lock while the server kept running.
 *
 * `suspendDatabase()` closes the three databases in a process that is not
 * leaving: a locked instance waiting for its passphrase (for hours, perhaps),
 * first-run encryption swapping the files. It used to release the instance
 * lock on the way, because `disconnect()` shares its close with the process
 * teardown. A second Quilltap started on the same data directory then found
 * no lock, claimed it, and opened and migrated the databases beside the
 * first; the first, unlocked later, was refused its own data directory.
 *
 * This suite runs the real manager, backend and lock module against a real
 * directory (suspend-resume-reconnect.test.ts beside it stubs the lock and
 * covers the handles):
 *
 *   1. after `suspendDatabase()` the lock file is still there, still this
 *      process's record, and its heartbeat is still beating;
 *   2. another process asking for the lock while suspended is refused;
 *   3. `resumeDatabase()` succeeds — it re-enters the record this process
 *      kept, rather than being refused by it;
 *   4. `closeDatabase()` — the process is done — still releases the lock.
 *
 * Guards: lib/database/manager.ts, lib/database/backends/sqlite/backend.ts
 */

import { spawnSync } from 'child_process';
import path from 'path';
import os from 'os';
import fs from 'fs';

import {
  initializeDatabase,
  suspendDatabase,
  resumeDatabase,
  closeDatabase,
  _resetForTesting,
} from '@/lib/database/manager';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { stopLockHeartbeat } from '@/lib/database/backends/sqlite/instance-lock';
import { getInstanceLockPath } from '@/lib/paths';

// The manager is globally mocked in jest.setup.ts; this suite is about the
// real thing.
jest.unmock('@/lib/database/manager');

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

// Startup side-effects that have nothing to do with the lock.
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  runIntegrityCheck: jest.fn(),
  startPeriodicCheckpoints: jest.fn(),
  stopPeriodicCheckpoints: jest.fn(),
  runShutdownCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  runLLMLogsIntegrityCheck: jest.fn(),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
  stopLLMLogsPeriodicCheckpoints: jest.fn(),
  runLLMLogsShutdownCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  runMountIndexIntegrityCheck: jest.fn(),
  startMountIndexPeriodicCheckpoints: jest.fn(),
  stopMountIndexPeriodicCheckpoints: jest.fn(),
  runMountIndexShutdownCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/physical-backup', () => ({
  createPhysicalBackup: jest.fn().mockResolvedValue(undefined),
  createLLMLogsPhysicalBackup: jest.fn().mockResolvedValue(undefined),
  createMountIndexPhysicalBackup: jest.fn().mockResolvedValue(undefined),
  applyRetentionPolicy: jest.fn().mockResolvedValue(undefined),
}));

// Connecting the real backend installs the process's stop-signal and fatal
// handlers (lib/process-lifecycle.ts). Take off whatever this suite added, as
// suspend-resume-reconnect.test.ts does.
const LIFECYCLE_EVENTS = ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'] as const;
const listenersBeforeSuite = new Map(
  LIFECYCLE_EVENTS.map((event) => [event, process.listeners(event as NodeJS.Signals)]),
);
afterAll(() => {
  for (const event of LIFECYCLE_EVENTS) {
    const kept = listenersBeforeSuite.get(event) ?? [];
    for (const listener of process.listeners(event as NodeJS.Signals)) {
      if (!kept.includes(listener)) process.removeListener(event, listener as (...args: unknown[]) => void);
    }
  }
  globalThis.__quilltapProcessLifecycle = undefined;
});

interface LockOnDisk {
  pid: number;
  startedAt: string;
  lastHeartbeat: string;
  history: Array<{ event: string }>;
}

/** The lock module's heartbeat period (HEARTBEAT_INTERVAL_MS). */
const HEARTBEAT_INTERVAL_MS = 60_000;

describe('#422 — a suspended database keeps the instance lock', () => {
  let tmpDir: string;
  let lockPath: string;
  let savedDataDir: string | undefined;

  const readLock = (): LockOnDisk => JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockOnDisk;

  beforeEach(() => {
    // The heartbeat is an interval; faked, a test can let a minute pass. The
    // promise machinery the connect path awaits is left real.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-issue422-'));
    savedDataDir = process.env.QUILLTAP_DATA_DIR;
    process.env.QUILLTAP_DATA_DIR = tmpDir;
    globalThis.__quilltapInstanceLockPath = undefined;
    globalThis.__quilltapInstanceHeartbeatInterval = undefined;
    globalThis.__quilltapInstanceLockOwner = undefined;
    _resetForTesting();
    lockPath = getInstanceLockPath();
  });

  afterEach(async () => {
    try {
      await closeDatabase();
    } catch {
      /* already down */
    }
    stopLockHeartbeat();
    _resetForTesting();
    jest.useRealTimers();
    if (savedDataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
    else process.env.QUILLTAP_DATA_DIR = savedDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('leaves the lock file in place, still this process’s record', async () => {
    await initializeDatabase();
    const held = readLock();
    expect(held.pid).toBe(process.pid);

    await expect(suspendDatabase()).resolves.toEqual({ suspended: true, closeFailures: [] });

    // The databases are closed...
    expect(getRawDatabase()).toBeNull();
    // ...and the lock is exactly the record that was there: not released, not
    // rewritten.
    expect(fs.existsSync(lockPath)).toBe(true);
    const whileSuspended = readLock();
    expect(whileSuspended.pid).toBe(process.pid);
    expect(whileSuspended.startedAt).toBe(held.startedAt);
    expect(whileSuspended.history.map((entry) => entry.event)).not.toContain('released');
  });

  it('keeps the heartbeat beating while suspended', async () => {
    await initializeDatabase();
    await suspendDatabase();
    const before = readLock().lastHeartbeat;
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();

    // A locked instance can sit for hours. Every other process tells that it
    // is alive by this timestamp.
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    const afterOne = readLock().lastHeartbeat;
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    const afterTwo = readLock().lastHeartbeat;

    expect(new Date(afterOne).getTime()).toBe(new Date(before).getTime() + HEARTBEAT_INTERVAL_MS);
    expect(new Date(afterTwo).getTime()).toBe(new Date(afterOne).getTime() + HEARTBEAT_INTERVAL_MS);
    expect(fs.existsSync(lockPath)).toBe(true);
  });

  it('is still seen as held by another process while suspended', async () => {
    await initializeDatabase();
    await suspendDatabase();

    // What `npx quilltap db --lock-status` asks, from a process that is not
    // this one. Released, the lock read "absent" here and a second Quilltap
    // was free to take the data directory.
    const lockHelpers = path.join(process.cwd(), 'packages', 'quilltap', 'lib', 'lock-helpers.js');
    const asked = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(require(process.argv[1]).getLockStatus(process.argv[2]).state)', lockHelpers, path.dirname(lockPath)],
      { encoding: 'utf8' },
    );

    expect(asked.stderr).toBe('');
    expect(asked.stdout).toBe('active');
  });

  it('resumes: the connect re-enters the lock this process kept', async () => {
    await initializeDatabase();
    await suspendDatabase();
    jest.advanceTimersByTime(3 * HEARTBEAT_INTERVAL_MS);

    await expect(resumeDatabase()).resolves.not.toBeNull();

    expect(getRawDatabase()).not.toBeNull();
    const resumed = readLock();
    expect(resumed.pid).toBe(process.pid);
    // Its own record taken again, not a stale one claimed from somebody else.
    const events = resumed.history.map((entry) => entry.event);
    expect(events).not.toContain('stale-claimed');
    expect(events).not.toContain('released');
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();
  });

  it('still releases the lock when the database is closed for good', async () => {
    await initializeDatabase();
    await suspendDatabase();
    await resumeDatabase();

    await closeDatabase();

    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('releases the lock when closed for good while suspended', async () => {
    await initializeDatabase();
    await suspendDatabase();
    expect(fs.existsSync(lockPath)).toBe(true);

    await closeDatabase();

    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
