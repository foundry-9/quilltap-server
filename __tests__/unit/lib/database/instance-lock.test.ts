/**
 * Unit tests for Instance Lock Manager
 *
 * Tests cover:
 * - Environment detection
 * - Lock file reading/parsing
 * - PID liveness checks
 * - Lock acquisition (clean, re-entrant, stale claim)
 * - The liveness decision, against the verdict table shared with the CLI
 * - Lock release
 * - Lock override with PID verification
 * - Heartbeat start/stop
 * - InstanceLockError
 *
 * `fs` is mocked throughout. What the module does with real files — a corrupt
 * or unreadable lock file at start-up, a heartbeat tick that cannot read the
 * lock — is in instance-lock-file-states.test.ts beside this file.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

import verdictTable from './instance-lock-verdicts.fixture.json';

// ============================================================================
// Mocks
// ============================================================================

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

const mockFs = {
  readFileSync: jest.fn(),
  writeFileSync: jest.fn(),
  renameSync: jest.fn(),
  unlinkSync: jest.fn(),
  openSync: jest.fn(),
  writeSync: jest.fn(),
  fsyncSync: jest.fn(),
  closeSync: jest.fn(),
  linkSync: jest.fn(),
  existsSync: jest.fn(),
  constants: {
    O_CREAT: 0o100,
    O_EXCL: 0o200,
    O_WRONLY: 0o1,
  },
};
jest.mock('fs', () => mockFs);


jest.mock('os', () => ({
  hostname: () => 'test-host',
}));

// ============================================================================
// Helpers
// ============================================================================

interface LockFileContent {
  pid: number;
  hostname: string;
  startedAt: string;
  lastHeartbeat: string;
  environment: string;
  processTitle: string;
  processArgv0: string;
  port?: number;
  history: Array<{ event: string; pid: number; hostname: string; timestamp: string; detail?: string }>;
}

/** Any temp file the module writes beside the lock: `<lock>.<pid>.<random>.tmp`. */
const TMP_PATH = /^\/mock\/data\/quilltap\.lock\.\d+\.[0-9a-f]+\.tmp$/;

function errno(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function createMockLockContent(overrides?: Partial<LockFileContent>): LockFileContent {
  return {
    pid: 12345,
    hostname: 'test-host',
    startedAt: '2026-01-01T00:00:00.000Z',
    lastHeartbeat: new Date().toISOString(),
    environment: 'local',
    processTitle: 'node',
    processArgv0: '/usr/bin/node',
    history: [],
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('Instance Lock Manager', () => {
  let instanceLock: typeof import('@/lib/database/backends/sqlite/instance-lock');
  const originalKill = process.kill;
  const originalEnv = { ...process.env };
  const LOCK_PATH = '/mock/data/quilltap.lock';

  beforeEach(async () => {
    jest.resetModules();
    jest.clearAllMocks();
    // clearAllMocks keeps implementations. A link or write a test has rigged
    // to fail must not carry over into the next test's clean acquisition.
    (mockFs.linkSync as jest.Mock).mockReset();
    (mockFs.writeSync as jest.Mock).mockReset();
    jest.useFakeTimers();

    // Reset env
    process.env = { ...originalEnv };
    delete process.env.ELECTRON_DEV;
    delete process.env.DOCKER_CONTAINER;

    // Reset globals
    globalThis.__quilltapInstanceLockPath = undefined;
    globalThis.__quilltapInstanceHeartbeatInterval = undefined;
    globalThis.__quilltapInstanceLockOwner = undefined;
    globalThis.__quilltapInstanceLockShutdownHandler = undefined;

    // Patch setInterval to return an object with unref() (fake timers return a primitive number)
    const origSetInterval = globalThis.setInterval;
    jest.spyOn(globalThis, 'setInterval').mockImplementation((fn: TimerHandler, ms?: number) => {
      const id = origSetInterval(fn, ms);
      // Wrap the numeric ID in an object with unref() so instance-lock.ts doesn't crash
      const wrapped = Object.assign(Object.create(null), { _id: id, unref: () => {}, ref: () => wrapped, hasRef: () => false, refresh: () => wrapped, [Symbol.toPrimitive]: () => id });
      return wrapped as unknown as ReturnType<typeof setInterval>;
    });

    instanceLock = await import('@/lib/database/backends/sqlite/instance-lock');
  });

  afterEach(() => {
    process.kill = originalKill;
    process.env = { ...originalEnv };
    jest.useRealTimers();

    // Clean up any heartbeat
    if (globalThis.__quilltapInstanceHeartbeatInterval) {
      clearInterval(globalThis.__quilltapInstanceHeartbeatInterval);
      globalThis.__quilltapInstanceHeartbeatInterval = undefined;
    }
  });

  // ==========================================================================
  // detectEnvironmentType
  // ==========================================================================

  describe('detectEnvironmentType', () => {
    it('should return electron when ELECTRON_DEV env is set', () => {
      process.env.ELECTRON_DEV = 'true';
      expect(instanceLock.detectEnvironmentType()).toBe('electron');
    });

    it('should return docker when DOCKER_CONTAINER=true', () => {
      process.env.DOCKER_CONTAINER = 'true';
      expect(instanceLock.detectEnvironmentType()).toBe('docker');
    });

    it('should return docker when /.dockerenv exists', () => {
      (mockFs.existsSync as jest.Mock).mockReturnValue(true);
      expect(instanceLock.detectEnvironmentType()).toBe('docker');
    });

    it('should return local when no environment markers', () => {
      (mockFs.existsSync as jest.Mock).mockReturnValue(false);
      expect(instanceLock.detectEnvironmentType()).toBe('local');
    });

    it('should prioritize electron over docker', () => {
      process.env.ELECTRON_DEV = 'true';
      process.env.DOCKER_CONTAINER = 'true';
      expect(instanceLock.detectEnvironmentType()).toBe('electron');
    });
  });

  // ==========================================================================
  // readLockFile
  // ==========================================================================

  describe('readLockFile', () => {
    it('should return the record for a valid lock file', () => {
      const content = createMockLockContent();
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({ status: 'ok', content });
    });

    it('should report a missing file (ENOENT) as absent', () => {
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw errno('ENOENT'); });

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({ status: 'absent' });
    });

    // A file that is there is never "no lock", whatever is wrong with it.
    it('should report an empty file as corrupt, not absent', () => {
      (mockFs.readFileSync as jest.Mock).mockReturnValue('');

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({
        status: 'corrupt',
        reason: 'the file is empty',
      });
    });

    it('should report invalid JSON as corrupt', () => {
      (mockFs.readFileSync as jest.Mock).mockReturnValue('not json{{{');

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({
        status: 'corrupt',
        reason: expect.stringContaining('not valid JSON'),
      });
    });

    it.each([
      ['pid is not a number', { pid: 'not-a-number', hostname: 'test', history: [] }],
      ['hostname is not a string', { pid: 123, hostname: 456, history: [] }],
      ['history is not an array', { pid: 123, hostname: 'test', history: 'not-array' }],
      ['the JSON is null', null],
      ['the JSON is an array', []],
    ])('should report JSON that is not a lock record as corrupt when %s', (_label, value) => {
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(value));

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({
        status: 'corrupt',
        reason: 'valid JSON, but not a lock record',
      });
    });

    it('should report a non-ENOENT read error as unreadable, with the reason', () => {
      const error = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw error; });

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({
        status: 'unreadable',
        reason: 'EACCES: permission denied',
      });
    });
  });

  // ==========================================================================
  // isPidAlive
  // ==========================================================================

  describe('isPidAlive', () => {
    it('should return true when process.kill succeeds', () => {
      process.kill = jest.fn() as typeof process.kill;

      expect(instanceLock.isPidAlive(12345)).toBe(true);
    });

    it('should return true on EPERM (process exists, no permission)', () => {
      const error = new Error('EPERM') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      process.kill = jest.fn().mockImplementation(() => { throw error; }) as typeof process.kill;

      expect(instanceLock.isPidAlive(12345)).toBe(true);
    });

    it('should return false on ESRCH (no such process)', () => {
      const error = new Error('ESRCH') as NodeJS.ErrnoException;
      error.code = 'ESRCH';
      process.kill = jest.fn().mockImplementation(() => { throw error; }) as typeof process.kill;

      expect(instanceLock.isPidAlive(12345)).toBe(false);
    });
  });

  // ==========================================================================
  // acquireInstanceLock
  // ==========================================================================

  describe('acquireInstanceLock', () => {
    it('should create the lock by linking a finished temp file into place', () => {
      // No lock on disk.
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw errno('ENOENT'); });
      (mockFs.openSync as jest.Mock).mockReturnValue(42);

      instanceLock.acquireInstanceLock(LOCK_PATH);

      // The whole record goes to a temp file beside the lock...
      const [tmpPath, flags] = (mockFs.openSync as jest.Mock).mock.calls[0] as [string, string];
      expect(tmpPath).toMatch(TMP_PATH);
      expect(flags).toBe('wx');
      expect(mockFs.writeSync).toHaveBeenCalledWith(42, expect.any(String), 0, 'utf8');
      const written = JSON.parse((mockFs.writeSync as jest.Mock).mock.calls[0][1] as string);
      expect(written.pid).toBe(process.pid);
      expect(mockFs.fsyncSync).toHaveBeenCalledWith(42);
      expect(mockFs.closeSync).toHaveBeenCalledWith(42);

      // ...and only then appears at the lock path, by a link that fails if a
      // lock is already there. The temp name is removed afterwards.
      expect(mockFs.linkSync).toHaveBeenCalledWith(tmpPath, LOCK_PATH);
      expect((mockFs.writeSync as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        (mockFs.linkSync as jest.Mock).mock.invocationCallOrder[0]
      );
      expect(mockFs.unlinkSync).toHaveBeenCalledWith(tmpPath);

      // The lock path itself is never opened for writing or renamed onto, so
      // there is no moment at which it exists half-written.
      expect(mockFs.openSync).toHaveBeenCalledTimes(1);
      expect(mockFs.renameSync).not.toHaveBeenCalled();
    });

    it('should decide on the other record when a lock appears between the read and the create', () => {
      const theirs = createMockLockContent({ pid: 99999, hostname: 'test-host' });
      (mockFs.readFileSync as jest.Mock)
        .mockImplementationOnce(() => { throw errno('ENOENT'); })
        .mockReturnValue(JSON.stringify(theirs));
      (mockFs.linkSync as jest.Mock).mockImplementation(() => { throw errno('EEXIST'); });
      process.kill = jest.fn() as typeof process.kill; // their PID is alive

      expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(
        instanceLock.InstanceLockError
      );

      // Their lock was not written over.
      expect(mockFs.renameSync).not.toHaveBeenCalled();
    });

    it('should fall back to an exclusive create where the filesystem has no hard links', () => {
      let onDisk: string | null = null;
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => {
        if (onDisk === null) throw errno('ENOENT');
        return onDisk;
      });
      (mockFs.linkSync as jest.Mock).mockImplementation(() => { throw errno('ENOTSUP'); });
      (mockFs.openSync as jest.Mock).mockReturnValue(42);
      (mockFs.writeSync as jest.Mock).mockImplementation((...args: unknown[]) => {
        // Only the write that follows the exclusive open of the lock path lands there.
        const lastOpen = (mockFs.openSync as jest.Mock).mock.calls.at(-1)?.[0];
        if (lastOpen === LOCK_PATH) onDisk = args[1] as string;
      });

      instanceLock.acquireInstanceLock(LOCK_PATH);

      expect(mockFs.openSync).toHaveBeenCalledWith(
        LOCK_PATH,
        mockFs.constants.O_CREAT | mockFs.constants.O_EXCL | mockFs.constants.O_WRONLY
      );
      expect(JSON.parse(onDisk as unknown as string).pid).toBe(process.pid);
      expect(globalThis.__quilltapInstanceLockOwner?.pid).toBe(process.pid);
    });

    it('should not count a no-hard-links create that another process claimed over', () => {
      // Our exclusive create succeeds, but by the time we read the file back it
      // holds a live process's record: it took our still-empty file for debris.
      const theirs = createMockLockContent({ pid: 99999, hostname: 'test-host' });
      (mockFs.readFileSync as jest.Mock)
        .mockImplementationOnce(() => { throw errno('ENOENT'); })
        .mockReturnValue(JSON.stringify(theirs));
      (mockFs.linkSync as jest.Mock).mockImplementation(() => { throw errno('ENOTSUP'); });
      (mockFs.openSync as jest.Mock).mockReturnValue(42);
      process.kill = jest.fn() as typeof process.kill; // their PID is alive

      expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(
        instanceLock.InstanceLockError
      );

      expect(globalThis.__quilltapInstanceLockOwner).toBeUndefined();
      expect(mockFs.renameSync).not.toHaveBeenCalled();
    });

    it('should give up, without claiming anything, on a lock that keeps appearing and vanishing', () => {
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw errno('ENOENT'); });
      (mockFs.linkSync as jest.Mock).mockImplementation(() => { throw errno('EEXIST'); });

      expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(/Retry acquisition/);

      expect(mockFs.linkSync).toHaveBeenCalledTimes(3);
      expect(mockFs.renameSync).not.toHaveBeenCalled();
      expect(globalThis.__quilltapInstanceLockOwner).toBeUndefined();
    });

    describe('listening port', () => {
      const acquireFresh = (): Record<string, unknown> => {
        const enoent = new Error('ENOENT') as NodeJS.ErrnoException;
        enoent.code = 'ENOENT';
        (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw enoent; });
        (mockFs.openSync as jest.Mock).mockReturnValue(42);
        instanceLock.acquireInstanceLock(LOCK_PATH);
        return JSON.parse((mockFs.writeSync as jest.Mock).mock.calls[0][1] as string);
      };

      it('records PORT in a freshly written lock', () => {
        process.env.PORT = '3005';
        expect(acquireFresh().port).toBe(3005);
      });

      it('records 3000 when PORT is unset', () => {
        delete process.env.PORT;
        expect(acquireFresh().port).toBe(3000);
      });

      it('omits the port when PORT is not a valid port', () => {
        process.env.PORT = 'banana';
        expect(acquireFresh()).not.toHaveProperty('port');
      });

      it('replaces a stale holder\'s port when claiming its lock', () => {
        process.env.PORT = '3007';
        const content = createMockLockContent({ pid: 99999, hostname: 'test-host', port: 3001 });
        (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));
        process.kill = jest.fn().mockImplementation(() => {
          const err = new Error('ESRCH') as NodeJS.ErrnoException;
          err.code = 'ESRCH';
          throw err;
        }) as unknown as typeof process.kill;

        instanceLock.acquireInstanceLock(LOCK_PATH);

        const written = JSON.parse((mockFs.writeFileSync as jest.Mock).mock.calls[0][1] as string);
        expect(written.port).toBe(3007);
      });
    });

    it('should re-acquire lock for same PID (re-entrant HMR)', () => {
      const content = createMockLockContent({
        pid: process.pid,
        hostname: 'test-host',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      instanceLock.acquireInstanceLock(LOCK_PATH);

      // Should write updated lock file (not use openSync)
      expect(mockFs.writeFileSync).toHaveBeenCalled();
      expect(mockFs.renameSync).toHaveBeenCalled();
    });

    it('should claim stale lock when PID is dead on same host', () => {
      const content = createMockLockContent({
        pid: 99999,
        hostname: 'test-host',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      // PID is dead
      const esrch = new Error('ESRCH') as NodeJS.ErrnoException;
      esrch.code = 'ESRCH';
      process.kill = jest.fn().mockImplementation(() => { throw esrch; }) as typeof process.kill;

      instanceLock.acquireInstanceLock(LOCK_PATH);

      // Should have written new lock content
      expect(mockFs.writeFileSync).toHaveBeenCalled();
      expect(mockFs.renameSync).toHaveBeenCalled();
    });

    it('should throw InstanceLockError when live process holds lock on same host', () => {
      const content = createMockLockContent({
        pid: 99999,
        hostname: 'test-host',
        environment: 'local',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      // PID is alive
      process.kill = jest.fn() as typeof process.kill;

      expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(
        instanceLock.InstanceLockError
      );
    });

    it('should throw InstanceLockError for VM/container with recent heartbeat', () => {
      const content = createMockLockContent({
        pid: 99999,
        hostname: 'other-host',
        environment: 'docker',
        lastHeartbeat: new Date().toISOString(), // very fresh
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(
        instanceLock.InstanceLockError
      );
    });

    it('should claim lock for different hostname with stale heartbeat', () => {
      const content = createMockLockContent({
        pid: 99999,
        hostname: 'other-host',
        environment: 'docker',
        lastHeartbeat: new Date(Date.now() - 10 * 60 * 1000).toISOString(), // 10 min ago
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      instanceLock.acquireInstanceLock(LOCK_PATH);

      expect(mockFs.writeFileSync).toHaveBeenCalled();
    });

    // Bug 126: a differing hostname is not proof of a differing machine, so a
    // fresh heartbeat must win over the name regardless of environment. The
    // old code claimed any non-docker foreign-hostname lock outright, which
    // would hand a second process the database of a live sibling whose OS
    // hostname had merely changed underneath it.
    it('should refuse a different hostname with a fresh heartbeat, whatever the environment', () => {
      for (const environment of ['local', 'electron', 'docker']) {
        const content = createMockLockContent({
          pid: 99999,
          hostname: 'other-host',
          environment,
          lastHeartbeat: new Date().toISOString(),
        });
        (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

        expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).toThrow(
          instanceLock.InstanceLockError
        );
      }
    });

    it('should claim a different hostname with a stale heartbeat, whatever the environment', () => {
      for (const environment of ['local', 'electron', 'docker']) {
        (mockFs.writeFileSync as jest.Mock).mockClear();
        const content = createMockLockContent({
          pid: 99999,
          hostname: 'other-host',
          environment,
          lastHeartbeat: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        });
        (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

        instanceLock.acquireInstanceLock(LOCK_PATH);

        expect(mockFs.writeFileSync).toHaveBeenCalled();
      }
    });
  });

  // ==========================================================================
  // The liveness decision, against the table shared with the CLI
  // ==========================================================================

  describe('decideLockClaim', () => {
    type Lock = import('@/lib/database/backends/sqlite/instance-lock').LockFileContent;
    interface Row {
      name: string;
      lock: unknown;
      pidAlive: boolean;
      looksLikeNode: boolean;
      now: string;
    }

    /** A PID that appears in no row, so no row is a re-entrant acquisition. */
    const ASKING_PID = 990001;

    // The server does not ask whether the PID looks like Node: `looksLikeNode`
    // is the CLI's input, and the CLI's `suspect` is a kind of held.
    const serverVerdict = (cliState: string) => (cliState === 'stale' ? 'stale' : 'held');

    const decide = (row: Row) =>
      instanceLock.decideLockClaim(row.lock as Lock, {
        hostname: verdictTable.hostname,
        pid: ASKING_PID,
        pidAlive: row.pidAlive,
        now: new Date(row.now).getTime(),
      }).verdict;

    it('uses the freshness window the table was written for', () => {
      expect(instanceLock.HEARTBEAT_FRESH_MS).toBe(verdictTable.heartbeatFreshMs);
    });

    it.each(verdictTable.agreed.map((row) => [row.name, row] as const))('%s', (_name, row) => {
      expect(decide(row)).toBe(serverVerdict(row.expected));
    });

    it.each(verdictTable.cliStricterThanServer.map((row) => [row.name, row] as const))(
      'where the CLI is deliberately stricter: %s',
      (_name, row) => {
        expect(decide(row)).toBe(row.expected.server);
      }
    );

    it('calls a lock with our own PID and hostname re-entrant', () => {
      const lock = createMockLockContent({ pid: ASKING_PID, hostname: 'test-host' }) as Lock;

      const decision = instanceLock.decideLockClaim(lock, {
        hostname: 'test-host',
        pid: ASKING_PID,
        pidAlive: true,
        now: Date.now(),
      });

      expect(decision.verdict).toBe('reentrant');
    });

    it('reports the facts the caller words its messages from', () => {
      const lock = createMockLockContent({
        hostname: 'other-host',
        lastHeartbeat: '2026-06-01T11:59:00.000Z',
      }) as Lock;

      expect(
        instanceLock.decideLockClaim(lock, {
          hostname: 'test-host',
          pid: ASKING_PID,
          pidAlive: false,
          now: new Date('2026-06-01T12:00:00.000Z').getTime(),
        })
      ).toEqual({ verdict: 'held', sameHost: false, heartbeatAgeMs: 60_000 });
    });
  });

  // ==========================================================================
  // Heartbeat ownership (bug 126)
  // ==========================================================================

  describe('heartbeat ownership', () => {
    /** Acquire cleanly, then run exactly one heartbeat tick. */
    function acquireThenTick(lockOnDisk: () => LockFileContent): void {
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => {
        const enoent = new Error('ENOENT') as NodeJS.ErrnoException;
        enoent.code = 'ENOENT';
        throw enoent;
      });
      instanceLock.acquireInstanceLock(LOCK_PATH);

      (mockFs.readFileSync as jest.Mock).mockImplementation(() =>
        JSON.stringify(lockOnDisk())
      );
      jest.advanceTimersByTime(60_000);
    }

    /** The lock record this process just wrote, as it sits on disk. */
    function ourLockOnDisk(): LockFileContent {
      const written = (mockFs.writeSync as jest.Mock).mock.calls.at(-1)?.[1] as string;
      return JSON.parse(written) as LockFileContent;
    }

    it('should not shut down when only the OS hostname has changed', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit should not be called');
      }) as never);

      // Same PID, same startedAt — only the name the OS reports has moved.
      acquireThenTick(() => ({ ...ourLockOnDisk(), hostname: 'renamed-host' }));
      jest.advanceTimersByTime(1000); // past the 500ms shutdown delay

      expect(exitSpy).not.toHaveBeenCalled();
      // ...and it kept heartbeating rather than standing down.
      expect(mockFs.renameSync).toHaveBeenCalledWith(expect.stringMatching(TMP_PATH), LOCK_PATH);
      exitSpy.mockRestore();
    });

    it('should shut down when another process has genuinely taken the lock', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

      acquireThenTick(() => ({
        ...ourLockOnDisk(),
        pid: 99999,
        startedAt: new Date(Date.now() + 1000).toISOString(),
      }));
      jest.advanceTimersByTime(1000); // past the 500ms shutdown delay

      expect(exitSpy).toHaveBeenCalledWith(1);
      exitSpy.mockRestore();
    });

    it('should close the database through the registered shutdown handler', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      const shutdown = jest.fn();
      instanceLock.registerInstanceLockShutdownHandler(shutdown);

      acquireThenTick(() => ({ ...ourLockOnDisk(), pid: 99999 }));
      jest.advanceTimersByTime(1000);

      expect(shutdown).toHaveBeenCalled();
      exitSpy.mockRestore();
    });
  });

  // ==========================================================================
  // releaseInstanceLock
  // ==========================================================================

  describe('releaseInstanceLock', () => {
    it('should delete lock file when owned by current process', () => {
      const content = createMockLockContent({
        pid: process.pid,
        hostname: 'test-host',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      instanceLock.releaseInstanceLock(LOCK_PATH);

      expect(mockFs.unlinkSync).toHaveBeenCalledWith(LOCK_PATH);
    });

    it('should skip release when not owned by current process', () => {
      const content = createMockLockContent({
        pid: 99999,
        hostname: 'test-host',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      instanceLock.releaseInstanceLock(LOCK_PATH);

      expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    });

    it('should handle missing lock file gracefully', () => {
      const enoent = new Error('ENOENT') as NodeJS.ErrnoException;
      enoent.code = 'ENOENT';
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw enoent; });

      expect(() => instanceLock.releaseInstanceLock(LOCK_PATH)).not.toThrow();
    });

    it('should never throw even on errors', () => {
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => {
        throw new Error('unexpected');
      });

      expect(() => instanceLock.releaseInstanceLock(LOCK_PATH)).not.toThrow();
    });

    it('should still release when only the hostname has changed (bug 126)', () => {
      // Our own lock, written before the OS renamed the machine. Refusing to
      // release it here is what left stale locks behind on a clean quit.
      const enoent = new Error('ENOENT') as NodeJS.ErrnoException;
      enoent.code = 'ENOENT';
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw enoent; });
      (mockFs.openSync as jest.Mock).mockReturnValue(42);
      instanceLock.acquireInstanceLock(LOCK_PATH);

      const written = JSON.parse(
        (mockFs.writeSync as jest.Mock).mock.calls.at(-1)?.[1] as string
      );
      (mockFs.readFileSync as jest.Mock).mockReturnValue(
        JSON.stringify({ ...written, hostname: 'renamed-host' })
      );

      instanceLock.releaseInstanceLock(LOCK_PATH);

      expect(mockFs.unlinkSync).toHaveBeenCalledWith(LOCK_PATH);
    });

    it('should skip release when the lock record is another process\'s', () => {
      const content = createMockLockContent({
        pid: 99999,
        startedAt: '2020-01-01T00:00:00.000Z',
      });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));

      instanceLock.releaseInstanceLock(LOCK_PATH);

      expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // InstanceLockError
  // ==========================================================================

  describe('InstanceLockError', () => {
    it('should have correct name, message, lockInfo, and lockPath', () => {
      const lockInfo = createMockLockContent();
      const error = new instanceLock.InstanceLockError(
        'test message',
        lockInfo as import('@/lib/database/backends/sqlite/instance-lock').LockFileContent,
        '/test/path'
      );

      expect(error.name).toBe('InstanceLockError');
      expect(error.message).toBe('test message');
      expect(error.lockInfo).toEqual(lockInfo);
      expect(error.lockPath).toBe('/test/path');
      expect(error).toBeInstanceOf(Error);
    });
  });

  // ==========================================================================
  // Heartbeat
  // ==========================================================================

  describe('Heartbeat management', () => {
    it('should start heartbeat interval', () => {
      instanceLock.startLockHeartbeat(LOCK_PATH);

      expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();
    });

    it('should stop heartbeat interval', () => {
      instanceLock.startLockHeartbeat(LOCK_PATH);
      expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();

      instanceLock.stopLockHeartbeat();
      expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
    });

    it('should stop previous heartbeat when starting new one (HMR safety)', () => {
      instanceLock.startLockHeartbeat(LOCK_PATH);
      const first = globalThis.__quilltapInstanceHeartbeatInterval;

      instanceLock.startLockHeartbeat(LOCK_PATH);
      const second = globalThis.__quilltapInstanceHeartbeatInterval;

      expect(second).toBeDefined();
      expect(second).not.toBe(first);
    });
  });

  // ==========================================================================
  // releaseActiveInstanceLock
  // ==========================================================================

  describe('releaseActiveInstanceLock', () => {
    it('should release active lock when one is set', () => {
      // Set up an active lock by acquiring one
      const enoent = new Error('ENOENT') as NodeJS.ErrnoException;
      enoent.code = 'ENOENT';
      (mockFs.readFileSync as jest.Mock).mockImplementation(() => { throw enoent; });
      (mockFs.openSync as jest.Mock).mockReturnValue(42);

      instanceLock.acquireInstanceLock(LOCK_PATH);

      // Release must see the record we actually wrote — ownership is decided
      // by PID plus acquisition timestamp, not by a matching hostname.
      const written = (mockFs.writeSync as jest.Mock).mock.calls.at(-1)?.[1] as string;
      jest.clearAllMocks();
      (mockFs.readFileSync as jest.Mock).mockReturnValue(written);

      instanceLock.releaseActiveInstanceLock();

      expect(mockFs.unlinkSync).toHaveBeenCalled();
    });

    it('should be a no-op when no active lock', () => {
      globalThis.__quilltapInstanceLockPath = undefined;

      instanceLock.releaseActiveInstanceLock();

      expect(mockFs.unlinkSync).not.toHaveBeenCalled();
    });
  });
});
