/**
 * @jest-environment node
 *
 * The instance lock against a real directory: what happens when the lock file
 * is there but is not a readable lock record.
 *
 * `readLockFile` used to answer `null` for three different things — no file, a
 * file that could not be read, a file that was not lock JSON — and every caller
 * read `null` as "no lock":
 *
 *   - Start-up. The first write of the lock was an exclusive create followed by
 *     a separate write, so a crash or power loss between the two left an empty
 *     file. From then on acquire read "no lock", tried the exclusive create,
 *     got EEXIST, re-read "no lock" and threw a plain Error — not an
 *     InstanceLockError, so the lock-conflict screen never showed — on every
 *     start, for ever.
 *   - The heartbeat. Any read error at all was "the lock file disappeared", and
 *     the server shut itself down.
 *
 * Also here, because they are about real files and real processes:
 *   - a lock whose PID now belongs to a program that is not Quilltap (#407);
 *   - a heartbeat that cannot write the lock file, which used to be logged
 *     only at debug (#409);
 *   - two processes claiming the same stale or corrupt lock, which used to
 *     both get it (#423).
 *
 * instance-lock.test.ts beside this file covers the decision logic against a
 * mocked `fs`; this one uses the filesystem, because the defects were about
 * what is actually on disk.
 *
 * Guards: lib/database/backends/sqlite/instance-lock.ts
 */

import { spawn, spawnSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  acquireInstanceLock,
  releaseInstanceLock,
  stopLockHeartbeat,
  InstanceLockError,
} from '@/lib/database/backends/sqlite/instance-lock';

jest.mock('@/lib/logger', () => {
  const mockChild = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return {
    logger: {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn(() => mockChild),
    },
  };
});

/** The child logger instance-lock.ts logs through. */
const moduleLogger = (
  jest.requireMock('@/lib/logger') as { logger: { child: () => Record<'info' | 'debug' | 'warn' | 'error', jest.Mock> } }
).logger.child();

interface LockOnDisk {
  pid: number;
  hostname: string;
  startedAt: string;
  lastHeartbeat: string;
  environment: string;
  history: Array<{ event: string; pid: number; detail?: string }>;
}

let dir: string;
let lockPath: string;

const readLock = (): LockOnDisk => JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockOnDisk;

function errno(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(`${code}: ${message}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

/** Make reads of the lock file (and only the lock file) fail with `code`. */
function failLockReads(code: string): jest.SpyInstance {
  const realRead = fs.readFileSync;
  return jest.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (file === lockPath) throw errno(code, `simulated failure reading ${lockPath}`);
    return (realRead as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);
}

/** A lock held by a live process on this host that is not us. */
function writeLiveForeignLock(): string {
  const now = new Date().toISOString();
  const content = JSON.stringify({
    pid: process.ppid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    environment: 'local',
    processTitle: 'node',
    processArgv0: process.argv[0],
    history: [],
  });
  fs.writeFileSync(lockPath, content);
  return content;
}

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.QUILLTAP_JOB_CHILD;
  globalThis.__quilltapInstanceLockPath = undefined;
  globalThis.__quilltapInstanceHeartbeatInterval = undefined;
  globalThis.__quilltapInstanceLockOwner = undefined;
  globalThis.__quilltapInstanceLockShutdownHandler = undefined;

  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-instance-lock-'));
  lockPath = path.join(dir, 'quilltap.lock');
});

afterEach(() => {
  stopLockHeartbeat();
  jest.restoreAllMocks();
  jest.useRealTimers();
  try {
    fs.chmodSync(lockPath, 0o600);
  } catch {
    // Not there, or not a file we changed the mode of.
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('acquireInstanceLock: the first write', () => {
  it('leaves a complete lock record and nothing else in the directory', () => {
    acquireInstanceLock(lockPath);

    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
    const lock = readLock();
    expect(lock.pid).toBe(process.pid);
    expect(lock.history.map((h) => h.event)).toEqual(['acquired']);
  });

  it('does not overwrite a lock that appeared between the read and the create', () => {
    const theirs = writeLiveForeignLock();
    // The first read says "no lock"; by the time we create, theirs is there.
    const realRead = fs.readFileSync;
    let reads = 0;
    jest.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (file === lockPath && reads++ === 0) throw errno('ENOENT', 'no such file or directory');
      return (realRead as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);

    expect(() => acquireInstanceLock(lockPath)).toThrow(InstanceLockError);

    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  describe('on a filesystem without hard links', () => {
    beforeEach(() => {
      jest.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw errno('ENOTSUP', 'operation not supported on socket, link');
      });
    });

    it('still acquires, and still leaves nothing but the lock', () => {
      acquireInstanceLock(lockPath);

      expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
      expect(readLock().pid).toBe(process.pid);
    });

    it('still refuses to overwrite a lock that appeared between the read and the create', () => {
      const theirs = writeLiveForeignLock();
      const realRead = fs.readFileSync;
      let reads = 0;
      jest.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (file === lockPath && reads++ === 0) throw errno('ENOENT', 'no such file or directory');
        return (realRead as (...args: unknown[]) => unknown)(file, ...rest);
      }) as typeof fs.readFileSync);

      expect(() => acquireInstanceLock(lockPath)).toThrow(InstanceLockError);

      expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
      expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
    });
  });
});

describe('acquireInstanceLock: a lock file that is not a lock record', () => {
  /** A crash's leftover: written, and then left alone for a minute. */
  function leaveBehind(content: string): void {
    fs.writeFileSync(lockPath, content);
    const aMinuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, aMinuteAgo, aMinuteAgo);
  }

  it.each([
    ['empty (a crash right after the create)', ''],
    ['half-written', '{\n  "pid": 4242,\n  "hostn'],
    ['garbage', 'not json{{{'],
    ['JSON that is not a lock record', '{"pid":"4242","hostname":7}'],
    ['JSON null', 'null'],
  ])('claims it when it is %s', (_label, content) => {
    leaveBehind(content);

    expect(() => acquireInstanceLock(lockPath)).not.toThrow();

    // The file afterwards is a valid lock for this process...
    const lock = readLock();
    expect(lock.pid).toBe(process.pid);
    expect(lock.hostname).toBe(os.hostname());
    expect(Number.isNaN(new Date(lock.startedAt).getTime())).toBe(false);
    expect(Number.isNaN(new Date(lock.lastHeartbeat).getTime())).toBe(false);
    expect(lock.history.map((h) => h.event)).toEqual(['stale-detected', 'stale-claimed']);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);

    // ...said so, naming the path...
    expect(moduleLogger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/corrupt/i),
      expect.objectContaining({ lockPath })
    );

    // ...and it is one this process owns: it heartbeats it and can release it.
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();
    releaseInstanceLock(lockPath);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('does not treat a corrupt lock as held by anyone: no InstanceLockError', () => {
    leaveBehind('');

    let thrown: unknown;
    try {
      acquireInstanceLock(lockPath);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeUndefined();
  });

  it('leaves one written a moment ago to the process that may still be writing it', () => {
    // An older CLI, and the fallback for filesystems without hard links,
    // create the file and then fill it in. Claimed in between, the lock had
    // two holders until the next heartbeat.
    fs.writeFileSync(lockPath, '');

    let thrown: unknown;
    try {
      acquireInstanceLock(lockPath);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as Error).message).toMatch(/incomplete and was written moments ago/);
    // No holder to name: the lock-conflict screen shows the message instead.
    expect((thrown as InstanceLockError).kind).toBe('incomplete');
    // Untouched: still the other writer's to finish.
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('');
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
  });
});

describe('acquireInstanceLock: a lock file that cannot be read', () => {
  function expectUnreadableRefusal(cause: RegExp): void {
    let thrown: unknown;
    try {
      acquireInstanceLock(lockPath);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(InstanceLockError);
    const error = thrown as InstanceLockError;
    expect(error.kind).toBe('unreadable');
    expect(error.message).toMatch(/could not be read/i);
    expect(error.message).toMatch(cause);
    expect(error.message).toContain(lockPath);
    expect(error.lockPath).toBe(lockPath);
    // Not claimed: no heartbeat, no ownership.
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
    expect(globalThis.__quilltapInstanceLockOwner).toBeUndefined();
  }

  it('refuses with an InstanceLockError that says why (EIO)', () => {
    const theirs = writeLiveForeignLock();
    const spy = failLockReads('EIO');

    expectUnreadableRefusal(/EIO/);

    spy.mockRestore();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
  });

  it('refuses when something that is not a file sits at the lock path (EISDIR)', () => {
    fs.mkdirSync(lockPath);

    expectUnreadableRefusal(/EISDIR/);

    expect(fs.statSync(lockPath).isDirectory()).toBe(true);
  });

  const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0;
  (canDenyRead ? it : it.skip)('refuses when the file is not readable by us (EACCES)', () => {
    const theirs = writeLiveForeignLock();
    fs.chmodSync(lockPath, 0o000);

    expectUnreadableRefusal(/EACCES/);

    fs.chmodSync(lockPath, 0o600);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
  });
});

describe('lock heartbeat: a tick that cannot make sense of the lock file', () => {
  let exitSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  /** One heartbeat interval, then past the 500ms shutdown delay. */
  function tick(): void {
    jest.advanceTimersByTime(60_000);
    jest.advanceTimersByTime(1_000);
  }

  it('does not exit on a read error, and beats again once the file is readable', () => {
    acquireInstanceLock(lockPath);
    const acquired = readLock();

    const spy = failLockReads('EIO');
    tick();

    expect(exitSpy).not.toHaveBeenCalled();
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();
    expect(moduleLogger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/could not be read/i),
      expect.objectContaining({ lockPath })
    );

    spy.mockRestore();
    tick();

    expect(exitSpy).not.toHaveBeenCalled();
    const beaten = readLock();
    expect(new Date(beaten.lastHeartbeat).getTime()).toBeGreaterThan(new Date(acquired.lastHeartbeat).getTime());
    expect(beaten.startedAt).toBe(acquired.startedAt);
  });

  it('does not exit on a corrupt lock file, and leaves it for the next tick', () => {
    acquireInstanceLock(lockPath);
    fs.writeFileSync(lockPath, '{ "pid": ');

    tick();

    expect(exitSpy).not.toHaveBeenCalled();
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeDefined();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('{ "pid": ');
    expect(moduleLogger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/corrupt/i),
      expect.objectContaining({ lockPath })
    );
  });

  it('still exits when the lock file is gone', () => {
    acquireInstanceLock(lockPath);
    fs.unlinkSync(lockPath);

    tick();

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
  });

  it('still exits when the lock now belongs to another process', () => {
    acquireInstanceLock(lockPath);
    writeLiveForeignLock();

    tick();

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
  });
});

// A failed heartbeat write lets the lock age towards the point where a
// process recording another hostname may claim it. It was logged at debug,
// so at the default level nothing showed until the other process had taken
// the database (#409).
const canDenyWrite = process.platform !== 'win32' && process.getuid?.() !== 0;
(canDenyWrite ? describe : describe.skip)('lock heartbeat: a tick that cannot write the lock file', () => {
  let exitSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    // Writable again, so the outer afterEach can remove the directory.
    fs.chmodSync(dir, 0o700);
  });

  const tick = (): void => {
    jest.advanceTimersByTime(60_000);
  };

  const heartbeatWarnings = () =>
    moduleLogger.warn.mock.calls.filter(([message]) => /heartbeat could not update the lock file/i.test(String(message)));
  const heartbeatErrors = () =>
    moduleLogger.error.mock.calls.filter(([message]) => /heartbeat keeps failing/i.test(String(message)));

  it('warns at the first failure and raises an error once failures run on', () => {
    acquireInstanceLock(lockPath);
    const acquired = readLock();
    fs.chmodSync(dir, 0o500); // read-only: the temp file for the rewrite cannot be created

    tick();

    expect(heartbeatWarnings()).toHaveLength(1);
    expect(heartbeatWarnings()[0][1]).toEqual(expect.objectContaining({ lockPath, consecutiveFailures: 1 }));
    expect(heartbeatErrors()).toHaveLength(0);

    tick();
    tick();

    expect(heartbeatErrors()).toHaveLength(1);
    expect(heartbeatErrors()[0][1]).toEqual(expect.objectContaining({ lockPath, consecutiveFailures: 3 }));
    // A failing write is not a lost lock: no shutdown, and the record is untouched.
    expect(exitSpy).not.toHaveBeenCalled();
    expect(readLock()).toEqual(acquired);
  });

  it('starts counting again once a heartbeat lands', () => {
    acquireInstanceLock(lockPath);
    fs.chmodSync(dir, 0o500);
    tick();
    tick();

    fs.chmodSync(dir, 0o700);
    tick();

    expect(moduleLogger.info).toHaveBeenCalledWith(
      'Instance lock heartbeat is updating the lock file again',
      expect.objectContaining({ lockPath, failedBeforeRecovery: 2 })
    );

    fs.chmodSync(dir, 0o500);
    tick();

    // One new failure after a recovery is a warning, not the third in a row.
    expect(heartbeatErrors()).toHaveLength(0);
    expect(heartbeatWarnings().at(-1)?.[1]).toEqual(expect.objectContaining({ consecutiveFailures: 1 }));
  });
});

// The reported case: the server stopped without releasing its lock, and its
// PID now belongs to an unrelated program. Every start used to refuse,
// naming remedies that did not fit (#407).
(process.platform === 'win32' ? describe.skip : describe)('acquireInstanceLock: a PID now held by a program that is not Quilltap', () => {
  let stranger: ChildProcess;

  beforeAll(() => {
    stranger = spawn('sleep', ['3600'], { stdio: 'ignore' });
  });

  afterAll(() => {
    stranger.kill('SIGKILL');
  });

  function writeLockFor(pid: number, heartbeatAgoMs: number): string {
    const content = JSON.stringify({
      pid,
      hostname: os.hostname(),
      startedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      lastHeartbeat: new Date(Date.now() - heartbeatAgoMs).toISOString(),
      environment: 'local',
      processTitle: 'node',
      processArgv0: process.argv[0],
      history: [],
    });
    fs.writeFileSync(lockPath, content);
    return content;
  }

  it('claims the lock when the heartbeat is an hour old, logging a stale claim', () => {
    writeLockFor(stranger.pid!, 3_600_000);

    acquireInstanceLock(lockPath);

    const lock = readLock();
    expect(lock.pid).toBe(process.pid);
    expect(lock.history.map((h) => h.event)).toEqual(['stale-detected', 'stale-claimed']);
    expect(moduleLogger.warn).toHaveBeenCalledWith(
      'Stale instance lock detected, claiming',
      expect.objectContaining({ lockPath, stalePid: stranger.pid })
    );
  });

  it('still refuses while the heartbeat is fresh', () => {
    const theirs = writeLockFor(stranger.pid!, 30_000);

    let thrown: unknown;
    try {
      acquireInstanceLock(lockPath);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as InstanceLockError).kind).toBe('held');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
  });
});

// Taking over a lock that is already there used to be a rename over it, which
// is not exclusive: two processes that read the same stale record both renamed
// their own record into place, both started a heartbeat, and both opened and
// migrated the database; the loser found out a minute later (#423). The claim
// now runs under a mutex beside the lock, `quilltap.lock.claim`, and re-reads
// the lock under it.
describe('acquireInstanceLock: claiming a stale or corrupt lock is exclusive (#423)', () => {
  const DEAD_PID = 2147480000; // not a process on any machine this runs on
  const CLI_LOCK_HELPERS = path.join(process.cwd(), 'packages', 'quilltap', 'lib', 'lock-helpers.js');
  let mutexPath: string;

  beforeEach(() => {
    mutexPath = `${lockPath}.claim`;
  });

  function writeStaleLock(): string {
    const content = JSON.stringify({
      pid: DEAD_PID,
      hostname: os.hostname(),
      startedAt: '2020-01-01T00:00:00.000Z',
      lastHeartbeat: '2020-01-01T00:00:00.000Z',
      environment: 'local',
      processTitle: 'node',
      processArgv0: process.argv[0],
      history: [],
    });
    fs.writeFileSync(lockPath, content);
    return content;
  }

  function attempt(): unknown {
    try {
      acquireInstanceLock(lockPath);
      return undefined;
    } catch (error) {
      return error;
    }
  }

  /**
   * Run `during` at the moment the first claimer is about to rename its
   * record over the lock: after it has judged the lock stale, before the lock
   * is its own. That is the window both claimers used to get through.
   */
  function atTheRename(during: () => void): jest.SpyInstance {
    const realRename = fs.renameSync;
    let fired = false;
    return jest.spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (to === lockPath && !fired) {
        fired = true;
        during();
      }
      return realRename(from, to);
    }) as typeof fs.renameSync);
  }

  /**
   * Run `during` just before the first claimer takes the claim mutex: after
   * it has read the lock and judged it, before it holds anything.
   */
  function beforeTheMutex(during: () => void): jest.SpyInstance {
    const realLink = fs.linkSync;
    let fired = false;
    return jest.spyOn(fs, 'linkSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (to === mutexPath && !fired) {
        fired = true;
        during();
      }
      return realLink(from, to);
    }) as typeof fs.linkSync);
  }

  it('lets one of two claimers of the same stale record have it, with the rename interleaved', () => {
    writeStaleLock();
    let second: unknown = 'never ran';
    const rename = atTheRename(() => {
      // The second claimer reads the same stale record the first did, and
      // would have renamed its own record in right here.
      second = attempt();
    });

    const first = attempt();

    // Exactly one of them holds the lock: the first, whose claim was under way.
    expect(first).toBeUndefined();
    expect(second).toBeInstanceOf(InstanceLockError);
    expect((second as InstanceLockError).kind).toBe('incomplete');
    expect((second as Error).message).toMatch(/taking over the instance lock/);
    // One record went in, not two.
    expect(rename.mock.calls.filter(([, to]) => to === lockPath)).toHaveLength(1);
    const lock = readLock();
    expect(lock.pid).toBe(process.pid);
    expect(lock.history.map((h) => h.event)).toEqual(['stale-detected', 'stale-claimed']);
    // And the mutex is gone with the claim.
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('holds off the CLI too: a real second process claiming the same stale record is refused', () => {
    writeStaleLock();
    let cli = { stdout: '', stderr: '' };
    atTheRename(() => {
      cli = spawnSync(
        process.execPath,
        [
          '-e',
          'const h = require(process.argv[1]);' +
          'try { h.acquireWriteLock(process.argv[2]); process.stdout.write("CLAIMED"); }' +
          'catch (e) { process.stdout.write("REFUSED locked=" + Boolean(e.locked) + " " + e.message); }',
          CLI_LOCK_HELPERS,
          dir,
        ],
        { encoding: 'utf8' },
      );
    });

    expect(attempt()).toBeUndefined();

    expect(cli.stderr).toBe('');
    expect(cli.stdout).toMatch(/^REFUSED locked=true /);
    expect(cli.stdout).toMatch(/taking over the instance lock/);
    // The server's record, untouched by the CLI's attempt or its exit.
    expect(readLock().pid).toBe(process.pid);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('does not replace a record another process claimed after this one judged the lock stale', () => {
    writeStaleLock();
    let theirs = '';
    beforeTheMutex(() => {
      // Another process got in first: by the time we hold the mutex the lock
      // is its fresh record, not the stale one we read.
      theirs = writeLiveForeignLock();
    });

    const thrown = attempt();

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as InstanceLockError).kind).toBe('held');
    expect((thrown as InstanceLockError).lockInfo.pid).toBe(process.ppid);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
    expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
  });

  it('does not replace a stale record whose heartbeat has moved since it was judged', () => {
    writeStaleLock();
    let beating = '';
    beforeTheMutex(() => {
      // Same holder, same acquisition, but it has just beaten: it is alive.
      beating = JSON.stringify({ ...JSON.parse(fs.readFileSync(lockPath, 'utf8')), hostname: 'another-machine', lastHeartbeat: new Date().toISOString() });
      fs.writeFileSync(lockPath, beating);
    });

    const thrown = attempt();

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as InstanceLockError).kind).toBe('held');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(beating);
  });

  it('does not replace a corrupt lock file that became a record while it was being claimed', () => {
    fs.writeFileSync(lockPath, '');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, aMinuteAgo, aMinuteAgo);
    let theirs = '';
    beforeTheMutex(() => {
      theirs = writeLiveForeignLock();
    });

    const thrown = attempt();

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as InstanceLockError).kind).toBe('held');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('does not replace a corrupt lock file that was written again, same bytes, while it was being claimed', () => {
    fs.writeFileSync(lockPath, '');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, aMinuteAgo, aMinuteAgo);
    beforeTheMutex(() => {
      // A writer without hard links has just created its lock, still empty.
      fs.writeFileSync(lockPath, '');
    });

    const thrown = attempt();

    expect(thrown).toBeInstanceOf(InstanceLockError);
    expect((thrown as InstanceLockError).kind).toBe('incomplete');
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('');
  });

  describe('a claim mutex left behind', () => {
    it('is removed, and the stale lock claimed, once it has sat untouched past the settle window', () => {
      writeStaleLock();
      fs.writeFileSync(mutexPath, '{"pid":4242,"token":"gone"}\n');
      const aMinuteAgo = new Date(Date.now() - 60_000);
      fs.utimesSync(mutexPath, aMinuteAgo, aMinuteAgo);

      expect(attempt()).toBeUndefined();

      expect(readLock().pid).toBe(process.pid);
      expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
      expect(moduleLogger.warn).toHaveBeenCalledWith(
        expect.stringMatching(/claim mutex left behind/),
        expect.objectContaining({ mutexPath })
      );
    });

    it('is left alone, and the lock with it, while it is fresh: its taker may be mid-claim', () => {
      const stale = writeStaleLock();
      const theirMutex = '{"pid":4242,"token":"live"}\n';
      fs.writeFileSync(mutexPath, theirMutex);

      const thrown = attempt();

      expect(thrown).toBeInstanceOf(InstanceLockError);
      expect((thrown as InstanceLockError).kind).toBe('incomplete');
      expect(fs.readFileSync(lockPath, 'utf8')).toBe(stale);
      expect(fs.readFileSync(mutexPath, 'utf8')).toBe(theirMutex);
      expect(globalThis.__quilltapInstanceHeartbeatInterval).toBeUndefined();
    });
  });

  it('claims through the mutex on a filesystem without hard links', () => {
    writeStaleLock();
    jest.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw errno('EPERM', 'operation not permitted, link');
    });

    expect(attempt()).toBeUndefined();

    expect(readLock().pid).toBe(process.pid);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });
});
