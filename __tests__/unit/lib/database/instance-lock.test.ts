/**
 * Unit tests for Instance Lock Manager
 *
 * Tests cover:
 * - Environment detection
 * - Lock file reading/parsing
 * - PID liveness checks
 * - Lock acquisition (clean, re-entrant, stale claim)
 * - Re-entry after the OS renames the machine between two acquisitions (#408)
 * - A same-host PID reused by something that is not Quilltap (#407)
 * - A live Node-shaped PID under another hostname (#409)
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
  statSync: jest.fn(),
  constants: {
    O_CREAT: 0o100,
    O_EXCL: 0o200,
    O_WRONLY: 0o1,
  },
};
jest.mock('fs', () => mockFs);


/** The hostname the mocked OS reports; a test may rename the machine. */
let mockHostname = 'test-host';
jest.mock('os', () => ({
  hostname: () => mockHostname,
}));

/**
 * The process-identity probe (`ps -p <pid> -o comm=` on macOS). Each test
 * chooses what the lock's PID turns out to be; the default is a Node process.
 */
const mockExecFileSync = jest.fn();
jest.mock('child_process', () => ({
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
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
  host?: string;
  history: Array<{ event: string; pid: number; hostname: string; timestamp: string; detail?: string }>;
}

/** Any temp file the module writes beside the lock: `<lock>.<pid>.<random>.tmp`. */
const TMP_PATH = /^\/mock\/data\/quilltap\.lock\.\d+\.[0-9a-f]+\.tmp$/;

function errno(code: string): NodeJS.ErrnoException {
  const error = new Error(code) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/**
 * Back the mocked `fs` with an in-memory directory holding the lock file (and
 * whatever the module writes beside it: temp files, the claim mutex), so a
 * test can acquire more than once and read back exactly what is on "disk".
 */
function withInMemoryLock(initial: LockFileContent | null = null): { read: () => LockFileContent | null } {
  const LOCK = '/mock/data/quilltap.lock';
  const files = new Map<string, string>();
  if (initial !== null) files.set(LOCK, JSON.stringify(initial));
  let lastOpened = '';
  (mockFs.readFileSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    const found = files.get(args[0] as string);
    if (found === undefined) throw errno('ENOENT');
    return found;
  });
  (mockFs.existsSync as jest.Mock).mockImplementation((...args: unknown[]) => files.has(args[0] as string));
  (mockFs.statSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    if (!files.has(args[0] as string)) throw errno('ENOENT');
    return { mtimeMs: Date.now() };
  });
  (mockFs.openSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    lastOpened = args[0] as string;
    return 42;
  });
  (mockFs.writeSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    files.set(lastOpened, args[1] as string);
  });
  (mockFs.linkSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    if (files.has(args[1] as string)) throw errno('EEXIST');
    files.set(args[1] as string, files.get(args[0] as string) ?? '');
  });
  (mockFs.writeFileSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    files.set(args[0] as string, args[1] as string);
  });
  (mockFs.renameSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    const moved = files.get(args[0] as string);
    if (moved === undefined) throw errno('ENOENT');
    files.set(args[1] as string, moved);
    files.delete(args[0] as string);
  });
  (mockFs.unlinkSync as jest.Mock).mockImplementation((...args: unknown[]) => {
    files.delete(args[0] as string);
  });
  return {
    read: () => {
      const onDisk = files.get(LOCK);
      return onDisk === undefined ? null : (JSON.parse(onDisk) as LockFileContent);
    },
  };
}

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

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
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const LOCK_PATH = '/mock/data/quilltap.lock';

  beforeEach(async () => {
    jest.resetModules();
    jest.clearAllMocks();
    mockHostname = 'test-host';
    // The probe reads /proc on Linux, which the mocked `fs` would answer with
    // the lock file. Pin the macOS probe so every platform runs the same test.
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' });
    mockExecFileSync.mockReset();
    mockExecFileSync.mockReturnValue('node\n');
    // No PID a test does not name is alive: a real probe of an arbitrary PID
    // would make the result depend on what is running on this machine.
    process.kill = jest.fn().mockImplementation(() => { throw errno('ESRCH'); }) as typeof process.kill;
    // clearAllMocks keeps implementations. A link or write a test has rigged
    // to fail, or an in-memory disk a test has wired up, must not carry over
    // into the next test.
    for (const fn of Object.values(mockFs)) {
      if (typeof fn === 'function') (fn as jest.Mock).mockReset();
    }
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

    instanceLock = await import('@/lib/database/backends/sqlite/instance-lock');
  });

  afterEach(() => {
    process.kill = originalKill;
    process.env = { ...originalEnv };
    Object.defineProperty(process, 'platform', originalPlatform);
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
        raw: '',
      });
    });

    it('should report invalid JSON as corrupt', () => {
      (mockFs.readFileSync as jest.Mock).mockReturnValue('not json{{{');

      expect(instanceLock.readLockFile(LOCK_PATH)).toEqual({
        status: 'corrupt',
        reason: expect.stringContaining('not valid JSON'),
        raw: 'not json{{{',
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
        raw: JSON.stringify(value),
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

      it('records 3000 when PORT is empty', () => {
        process.env.PORT = '';
        expect(acquireFresh().port).toBe(3000);
      });

      it('omits the port when PORT is not a valid port', () => {
        process.env.PORT = 'banana';
        expect(acquireFresh()).not.toHaveProperty('port');
      });

      it('replaces a stale holder\'s port when claiming its lock', () => {
        process.env.PORT = '3007';
        withInMemoryLock(createMockLockContent({ pid: 99999, hostname: 'test-host', port: 3001 }));
        process.kill = jest.fn().mockImplementation(() => {
          const err = new Error('ESRCH') as NodeJS.ErrnoException;
          err.code = 'ESRCH';
          throw err;
        }) as unknown as typeof process.kill;

        instanceLock.acquireInstanceLock(LOCK_PATH);

        const written = JSON.parse((mockFs.writeFileSync as jest.Mock).mock.calls[0][1] as string);
        expect(written.port).toBe(3007);
      });

      // The CLI calls the server at the address the lock records (#950).
      it('records the address the server binds', () => {
        process.env.QUILLTAP_HOST = '192.168.1.20';
        process.env.HOSTNAME = '0.0.0.0';
        expect(acquireFresh().host).toBe('192.168.1.20');
      });

      it('records the default address when HOSTNAME is only the machine\'s name', () => {
        delete process.env.QUILLTAP_HOST;
        process.env.HOSTNAME = 'some-machine';
        expect(acquireFresh().host).toBe('127.0.0.1');
      });

      it('replaces a stale holder\'s address when claiming its lock', () => {
        process.env.QUILLTAP_HOST = '0.0.0.0';
        withInMemoryLock(createMockLockContent({ pid: 99999, hostname: 'test-host', port: 3001, host: '192.168.1.20' }));
        process.kill = jest.fn().mockImplementation(() => { throw errno('ESRCH'); }) as unknown as typeof process.kill;

        instanceLock.acquireInstanceLock(LOCK_PATH);

        const written = JSON.parse((mockFs.writeFileSync as jest.Mock).mock.calls[0][1] as string);
        expect(written.host).toBe('0.0.0.0');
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
      withInMemoryLock(createMockLockContent({
        pid: 99999,
        hostname: 'test-host',
      }));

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
      withInMemoryLock(content);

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
        withInMemoryLock(content);

        instanceLock.acquireInstanceLock(LOCK_PATH);

        expect(mockFs.writeFileSync).toHaveBeenCalled();
      }
    });
  });

  // ==========================================================================
  // Acquisition over an existing record: whose it is, and who is alive
  // ==========================================================================

  describe('an owner snapshot lost across an HMR boundary (#570)', () => {
    it('getInstanceLockOwnership adopts the record carrying our PID', () => {
      const content = createMockLockContent({ pid: process.pid, startedAt: '2026-12-01T10:00:00.000Z' });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));
      globalThis.__quilltapInstanceLockPath = LOCK_PATH;
      globalThis.__quilltapInstanceLockOwner = undefined;

      expect(instanceLock.getInstanceLockOwnership()).toEqual({ pid: process.pid, startedAt: '2026-12-01T10:00:00.000Z' });
      expect(globalThis.__quilltapInstanceLockOwner).toMatchObject({ pid: process.pid, startedAt: '2026-12-01T10:00:00.000Z' });
    });

    it('stays null for a record carrying another PID', () => {
      const content = createMockLockContent({ pid: process.pid + 1, startedAt: '2026-12-01T10:00:00.000Z' });
      (mockFs.readFileSync as jest.Mock).mockReturnValue(JSON.stringify(content));
      globalThis.__quilltapInstanceLockPath = LOCK_PATH;

      expect(instanceLock.getInstanceLockOwnership()).toBeNull();
      expect(globalThis.__quilltapInstanceLockOwner).toBeUndefined();
    });

    it('stays null, reading nothing, when no lock is held', () => {
      expect(instanceLock.getInstanceLockOwnership()).toBeNull();
      expect(mockFs.readFileSync).not.toHaveBeenCalled();
    });
  });

  describe('acquisition over an existing record', () => {
    /** The child logger instance-lock.ts logs through, in this test's module registry. */
    const moduleLogger = () =>
      (jest.requireMock('@/lib/logger') as { logger: { child: () => Record<'info' | 'debug' | 'warn' | 'error', jest.Mock> } })
        .logger.child();

    function acquireExpectingRefusal(): import('@/lib/database/backends/sqlite/instance-lock').InstanceLockError {
      try {
        instanceLock.acquireInstanceLock(LOCK_PATH);
      } catch (error) {
        expect(error).toBeInstanceOf(instanceLock.InstanceLockError);
        return error as import('@/lib/database/backends/sqlite/instance-lock').InstanceLockError;
      }
      throw new Error('acquireInstanceLock did not refuse');
    }

    describe('the second acquisition of every start-up (#408)', () => {
      it('re-enters its own lock after the OS renames the machine between the two', () => {
        process.env.PORT = '3005';
        const disk = withInMemoryLock();

        instanceLock.acquireInstanceLock(LOCK_PATH); // migrations
        expect(disk.read()?.hostname).toBe('test-host');

        // Wi-Fi reconnects mid-migration; no heartbeat has rewritten the name.
        mockHostname = 'renamed-host';
        jest.setSystemTime(Date.now() + 30_000);

        expect(() => instanceLock.acquireInstanceLock(LOCK_PATH)).not.toThrow(); // SQLiteBackend.connect()

        const record = disk.read()!;
        expect(record.pid).toBe(process.pid);
        expect(record.hostname).toBe('renamed-host');
        expect(record.lastHeartbeat).toBe(new Date().toISOString());
        expect(record.port).toBe(3005);
        expect(record.history.at(-1)).toMatchObject({ event: 'acquired' });
        // ...and it is still the record the heartbeat will recognise as ours.
        expect(globalThis.__quilltapInstanceLockOwner).toMatchObject({
          pid: process.pid,
          startedAt: record.startedAt,
        });
      });

      it('refreshes the heartbeat, port and address of a record left by a dead process with its PID and hostname', () => {
        // A restarted container whose server was given its predecessor's PID.
        process.env.PORT = '3007';
        process.env.QUILLTAP_HOST = '0.0.0.0';
        const disk = withInMemoryLock(createMockLockContent({
          pid: process.pid,
          hostname: 'test-host',
          lastHeartbeat: minutesAgo(60),
          port: 3001,
          host: '192.168.1.20',
        }));

        instanceLock.acquireInstanceLock(LOCK_PATH);

        const record = disk.read()!;
        expect(record.lastHeartbeat).toBe(new Date().toISOString());
        expect(record.port).toBe(3007);
        expect(record.host).toBe('0.0.0.0');
      });

      it('does not take a record carrying its PID under another hostname for its own', () => {
        // Two containers on one volume, both running their server as the same PID.
        const theirs = createMockLockContent({ pid: process.pid, hostname: 'other-container', environment: 'docker' });
        const disk = withInMemoryLock(theirs);

        const error = acquireExpectingRefusal();

        expect(error.kind).toBe('held');
        expect(disk.read()).toEqual(theirs);
        // The PID was never probed: the process at that number here is us.
        expect(process.kill).not.toHaveBeenCalled();
      });
    });

    describe('a same-host PID now held by something that is not Quilltap (#407)', () => {
      beforeEach(() => {
        process.kill = jest.fn() as typeof process.kill; // alive
        mockExecFileSync.mockReturnValue('/bin/sleep\n');
      });

      it('claims the lock once its heartbeat is old, and says why', () => {
        const disk = withInMemoryLock(createMockLockContent({ pid: 4242, lastHeartbeat: minutesAgo(60) }));

        instanceLock.acquireInstanceLock(LOCK_PATH);

        const record = disk.read()!;
        expect(record.pid).toBe(process.pid);
        expect(record.history.map((h) => h.event)).toEqual(['stale-detected', 'stale-claimed']);
        expect(record.history[0].detail).toMatch(/PID 4242 is alive but does not look like a Quilltap process/);
        expect(mockExecFileSync).toHaveBeenCalledWith('ps', ['-p', '4242', '-o', 'comm='], expect.anything());
        expect(moduleLogger().warn).toHaveBeenCalledWith(
          'Stale instance lock detected, claiming',
          expect.objectContaining({ stalePid: 4242 })
        );
      });

      it('still refuses while the heartbeat is fresh, offering remedies that work on it', () => {
        const theirs = createMockLockContent({ pid: 4242, lastHeartbeat: minutesAgo(1) });
        const disk = withInMemoryLock(theirs);

        const error = acquireExpectingRefusal();

        expect(error.kind).toBe('held');
        expect(error.message).toMatch(/PID 4242 .* does not look like Quilltap/);
        expect(error.message).toMatch(/start again in \d+s/);
        expect(error.message).toContain('npx quilltap lock override --write');
        expect(error.message).not.toMatch(/Kill the other process/);
        expect(disk.read()).toEqual(theirs);
      });

      it('keeps the lock held when the probe cannot tell what the process is', () => {
        mockExecFileSync.mockImplementation(() => { throw new Error('ps timed out'); });
        withInMemoryLock(createMockLockContent({ pid: 4242, lastHeartbeat: minutesAgo(60) }));

        expect(acquireExpectingRefusal().kind).toBe('held');
      });

      it('keeps a live Node process held however old its heartbeat', () => {
        mockExecFileSync.mockReturnValue('next-server (v16.0.0)\n');
        withInMemoryLock(createMockLockContent({ pid: 4242, lastHeartbeat: minutesAgo(60) }));

        const error = acquireExpectingRefusal();

        expect(error.message).toMatch(/PID 4242 is running on this machine and looks like Quilltap/);
        expect(error.message).toContain('npx quilltap lock override --write');
      });
    });

    describe('a live Node process under another hostname (#409)', () => {
      it('holds the lock with a heartbeat six minutes old', () => {
        process.kill = jest.fn() as typeof process.kill; // alive
        const theirs = createMockLockContent({ pid: 4242, hostname: 'MacBook-Pro.local', lastHeartbeat: minutesAgo(6) });
        const disk = withInMemoryLock(theirs);

        const error = acquireExpectingRefusal();

        expect(error.kind).toBe('held');
        expect(error.message).toMatch(/PID 4242 is running on this machine and looks like Quilltap/);
        expect(error.message).toContain('the lock records hostname MacBook-Pro.local');
        expect(disk.read()).toEqual(theirs);
      });

      it('still claims it once that PID is gone', () => {
        const disk = withInMemoryLock(createMockLockContent({ pid: 4242, hostname: 'MacBook-Pro.local', lastHeartbeat: minutesAgo(6) }));

        instanceLock.acquireInstanceLock(LOCK_PATH);

        expect(disk.read()?.pid).toBe(process.pid);
      });

      it('still claims it when the process at that number here is not Quilltap (another PID namespace)', () => {
        process.kill = jest.fn() as typeof process.kill;
        mockExecFileSync.mockReturnValue('/sbin/launchd\n');
        const disk = withInMemoryLock(createMockLockContent({ pid: 1, hostname: '2656f2de3f8a', environment: 'docker', lastHeartbeat: minutesAgo(6) }));

        instanceLock.acquireInstanceLock(LOCK_PATH);

        expect(disk.read()?.pid).toBe(process.pid);
      });
    });

    it('refuses a fresh heartbeat under another hostname, naming the override and the wait', () => {
      withInMemoryLock(createMockLockContent({ pid: 4242, hostname: 'other-host', environment: 'docker', lastHeartbeat: minutesAgo(1) }));

      const error = acquireExpectingRefusal();

      expect(error.message).toMatch(/Docker container, PID 4242 on other-host/);
      expect(error.message).toMatch(/start again in \d+s/);
      expect(error.message).toContain('npx quilltap lock override --write');
      expect(error.message).not.toContain('--lock-clean');
    });
  });

  // ==========================================================================
  // pidLooksLikeNode
  // ==========================================================================

  describe('pidLooksLikeNode', () => {
    it.each([
      ['node', true],
      ['next-server (v16.0.0)', true],
      ['/Applications/Quilltap.app/Contents/MacOS/Quilltap', true],
      ['Electron', true],
      ['/bin/sleep', false],
      ['/sbin/launchd', false],
    ])('reads %s as %s', (command, expected) => {
      mockExecFileSync.mockReturnValue(`${command}\n`);

      expect(instanceLock.pidLooksLikeNode(4242)).toBe(expected);
    });

    it('answers true when it cannot tell', () => {
      mockExecFileSync.mockImplementation(() => { throw new Error('ps: timed out'); });

      expect(instanceLock.pidLooksLikeNode(4242)).toBe(true);
    });

    it('asks without a shell', () => {
      instanceLock.pidLooksLikeNode(4242);

      expect(mockExecFileSync).toHaveBeenCalledWith('ps', ['-p', '4242', '-o', 'comm='], expect.objectContaining({ timeout: 2000 }));
    });

    it.each([0, -1, 1.5])('answers false, without probing, for %s', (pid) => {
      expect(instanceLock.pidLooksLikeNode(pid)).toBe(false);
      expect(mockExecFileSync).not.toHaveBeenCalled();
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
      askerPid: number;
      now: string;
    }

    /** The table's usual asker: a PID that appears in no lock, so no row is a re-entrant acquisition. */
    const ASKING_PID = 990001;

    // The CLI's `suspect` is a kind of held.
    const serverVerdict = (cliState: string) => (cliState === 'stale' ? 'stale' : 'held');

    const facts = (overrides: Partial<import('@/lib/database/backends/sqlite/instance-lock').LockClaimFacts>) => ({
      hostname: 'test-host',
      pid: ASKING_PID,
      ownRecord: false,
      pidAlive: false,
      looksLikeNode: false,
      now: Date.now(),
      ...overrides,
    });

    const decide = (row: Row) =>
      instanceLock.decideLockClaim(row.lock as Lock, facts({
        hostname: verdictTable.hostname,
        pid: row.askerPid,
        pidAlive: row.pidAlive,
        looksLikeNode: row.looksLikeNode,
        now: new Date(row.now).getTime(),
      })).verdict;

    it('uses the freshness window the table was written for', () => {
      expect(instanceLock.HEARTBEAT_FRESH_MS).toBe(verdictTable.heartbeatFreshMs);
    });

    it('has no rows on which the server and the CLI are allowed to differ', () => {
      expect(Object.keys(verdictTable).sort()).toEqual(['about', 'agreed', 'heartbeatFreshMs', 'hostname']);
    });

    it.each(verdictTable.agreed.map((row) => [row.name, row] as const))('%s', (_name, row) => {
      expect(decide(row)).toBe(serverVerdict(row.expected));
    });

    it('calls a lock with our own PID and hostname re-entrant', () => {
      const lock = createMockLockContent({ pid: ASKING_PID, hostname: 'test-host' }) as Lock;

      expect(instanceLock.decideLockClaim(lock, facts({ pidAlive: true })).verdict).toBe('reentrant');
    });

    // #408: the record this process wrote is ours whatever hostname it carries.
    it('calls our own record re-entrant under any hostname', () => {
      const lock = createMockLockContent({ pid: ASKING_PID, hostname: 'renamed-host' }) as Lock;

      expect(instanceLock.decideLockClaim(lock, facts({ ownRecord: true })).verdict).toBe('reentrant');
    });

    // Two containers on one volume can both run their server as PID 7. Our own
    // PID number under another hostname is not us, and the probe would only
    // find us, so the heartbeat decides.
    it('does not count our own PID number under another hostname as ours, or as a live holder', () => {
      const fresh = createMockLockContent({ pid: ASKING_PID, hostname: 'other-container' }) as Lock;
      const old = createMockLockContent({
        pid: ASKING_PID,
        hostname: 'other-container',
        lastHeartbeat: new Date(Date.now() - 10 * 60_000).toISOString(),
      }) as Lock;

      expect(instanceLock.decideLockClaim(fresh, facts({ pidAlive: true, looksLikeNode: true })).verdict).toBe('held');
      expect(instanceLock.decideLockClaim(old, facts({ pidAlive: true, looksLikeNode: true })).verdict).toBe('stale');
    });

    it('reports the facts the caller words its messages from', () => {
      const lock = createMockLockContent({
        hostname: 'other-host',
        lastHeartbeat: '2026-06-01T11:59:00.000Z',
      }) as Lock;

      expect(
        instanceLock.decideLockClaim(lock, facts({ now: new Date('2026-06-01T12:00:00.000Z').getTime() }))
      ).toEqual({ verdict: 'held', sameHost: false, heartbeatAgeMs: 60_000, heartbeatFresh: true, heldBy: 'heartbeat' });
    });

    it.each([
      ['a live Node-shaped PID', { pidAlive: true, looksLikeNode: true }, 'other-host', 'process'],
      ['a live PID that is not Quilltap, heartbeat fresh', { pidAlive: true, looksLikeNode: false }, 'test-host', 'unrecognised-process'],
      ['a fresh heartbeat alone', { pidAlive: false, looksLikeNode: false }, 'other-host', 'heartbeat'],
    ] as const)('says what holds a held lock: %s', (_label, probe, hostname, heldBy) => {
      const lock = createMockLockContent({ hostname }) as Lock;

      expect(instanceLock.decideLockClaim(lock, facts(probe)).heldBy).toBe(heldBy);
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

    // The registered handler is the process lifecycle's tear-down-and-exit:
    // it owns the exit. The lock module exits by itself only as a fallback.
    it('leaves the exit to the registered shutdown handler', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      const shutdown = jest.fn();
      instanceLock.registerInstanceLockShutdownHandler(shutdown);

      acquireThenTick(() => ({ ...ourLockOnDisk(), pid: 99999 }));
      jest.advanceTimersByTime(1000);

      expect(shutdown).toHaveBeenCalledTimes(1);
      expect(exitSpy).not.toHaveBeenCalled();
      exitSpy.mockRestore();
    });

    it('still exits 1 when the registered shutdown handler throws', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      instanceLock.registerInstanceLockShutdownHandler(() => {
        throw new Error('close failed');
      });

      acquireThenTick(() => ({ ...ourLockOnDisk(), pid: 99999 }));
      jest.advanceTimersByTime(1000);

      expect(exitSpy).toHaveBeenCalledWith(1);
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
      expect(error.kind).toBe('held');
      expect(error).toBeInstanceOf(Error);
    });

    it('carries the kind it was given', () => {
      const error = new instanceLock.InstanceLockError(
        'unreadable',
        createMockLockContent() as import('@/lib/database/backends/sqlite/instance-lock').LockFileContent,
        '/test/path',
        'unreadable'
      );

      expect(error.kind).toBe('unreadable');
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
