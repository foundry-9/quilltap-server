/**
 * @jest-environment node
 *
 * Unit tests for the `quilltap` CLI write-lock helpers (acquireWriteLock /
 * releaseWriteLock) added so `quilltap db --write` can open the database
 * read-write while honouring the instance lockfile the server uses.
 *
 * Hard contract under test:
 *   - absent lock  -> acquire creates `<dataDir>/quilltap.lock` (our pid, with
 *                     an `acquired` history entry); getLockStatus reports active.
 *   - release      -> removes the lockfile (idempotent; never throws).
 *   - active lock  -> acquire REFUSES (no override) and leaves the lock untouched.
 *   - stale lock   -> acquire CLAIMS it (dead pid), recording stale-detected /
 *                     stale-claimed, exactly like the server.
 *
 * Further down:
 *   - what counts as held when the lock records a hostname other than ours
 *     (the case that let `db --write` open the database beside a live server);
 *   - the lock predicate (assessLockRecord) against the verdict table it
 *     shares with the server's decision;
 *   - ownership of a held write lock by PID + startedAt, not hostname;
 *   - that claiming a stale lock is exclusive: under the claim mutex the
 *     server takes too, `quilltap.lock.claim` (#423).
 *
 * Pure filesystem — no database, no encryption.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const {
  acquireWriteLock,
  releaseWriteLock,
  getLockStatus,
} = require(path.join(QUILLTAP_PKG, 'lib', 'lock-helpers'));

// `acquireWriteLock` hooks the process's exit and termination signals so a
// CLI run always lets go of its lock. In a Jest worker those hooks outlive the
// test: the worker is stopped with SIGTERM when the run ends, and the hook
// answered by calling `process.exit(143)` over a data directory long since
// removed. Take off whatever each test added.
const HOOKED_EVENTS = ['exit', 'SIGINT', 'SIGTERM'];
let listenersBefore;
beforeEach(() => {
  listenersBefore = new Map(HOOKED_EVENTS.map((event) => [event, process.listeners(event)]));
});
afterEach(() => {
  for (const [event, kept] of listenersBefore) {
    for (const listener of process.listeners(event)) {
      if (!kept.includes(listener)) process.removeListener(event, listener);
    }
  }
});

// A live, Node-shaped process that is not this one, to hold locks in tests. A
// lock carrying this process's own PID is no live holder to the CLI, as it is
// to the server: probing it would only find the asker.
let liveHolder;
beforeAll(() => {
  liveHolder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
});
afterAll(() => {
  liveHolder.kill();
});
const livePid = () => liveHolder.pid;

function writeLock(lockPath, overrides = {}) {
  const now = new Date().toISOString();
  fs.writeFileSync(
    lockPath,
    JSON.stringify(
      {
        pid: process.pid,
        hostname: os.hostname(),
        startedAt: now,
        lastHeartbeat: now,
        environment: 'local',
        processTitle: 'node',
        processArgv0: process.argv[0],
        history: [],
        ...overrides,
      },
      null,
      2,
    ),
  );
}

describe('quilltap CLI write-lock helpers', () => {
  let dir;
  let lockPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-test-'));
    lockPath = path.join(dir, 'quilltap.lock');
  });

  afterEach(() => {
    // Always release so the module's heartbeat timer is cleared and module
    // state (ownedLockPath) resets between tests.
    try { releaseWriteLock(dir); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('acquires a fresh lock when none exists', () => {
    acquireWriteLock(dir);

    expect(fs.existsSync(lockPath)).toBe(true);
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.hostname).toBe(os.hostname());
    expect(lock.history.some((h) => h.event === 'acquired')).toBe(true);
    // Any other process on this machine finds it held.
    const { assessLockRecord } = require(path.join(QUILLTAP_PKG, 'lib', 'lock-helpers'));
    expect(assessLockRecord(lock, {
      hostname: os.hostname(), askerPid: livePid(), pidAlive: true, looksLikeNode: true, now: Date.now(),
    }).state).toBe('active');
  });

  it('release removes the lockfile and is idempotent', () => {
    acquireWriteLock(dir);
    expect(fs.existsSync(lockPath)).toBe(true);

    releaseWriteLock(dir);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(getLockStatus(dir).state).toBe('absent');

    // Second release must be a silent no-op, not a throw.
    expect(() => releaseWriteLock(dir)).not.toThrow();
  });

  it('REFUSES to acquire when a live process holds the lock (no override)', () => {
    // A lock owned by another live, node-shaped pid reads as `active`.
    writeLock(lockPath, { pid: livePid(), processTitle: 'node' });
    expect(getLockStatus(dir).state).toBe('active');

    let caught;
    try {
      acquireWriteLock(dir);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.locked).toBe(true);

    // The existing lock must be left exactly as it was — no override.
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    expect(lock.history).toEqual([]);
  });

  it('CLAIMS a stale lock (dead pid), recording stale-detected/stale-claimed', () => {
    const deadPid = 2147480000; // almost certainly not a live process
    writeLock(lockPath, {
      pid: deadPid,
      startedAt: '2020-01-01T00:00:00.000Z',
      lastHeartbeat: '2020-01-01T00:00:00.000Z',
      history: [{ event: 'acquired', pid: deadPid, hostname: os.hostname(), timestamp: '2020-01-01T00:00:00.000Z' }],
    });
    expect(getLockStatus(dir).state).toBe('stale');

    acquireWriteLock(dir);

    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.history.some((h) => h.event === 'stale-detected')).toBe(true);
    expect(lock.history.some((h) => h.event === 'stale-claimed')).toBe(true);
  });
});

// ============================================================================
// One answer to "is this lock held" — and the server's answer at that.
//
// getLockStatus() gates every CLI writer (`db --write`, `db optimize`,
// `instances restore-key`, `maintenance run`). It used to treat any lock whose
// recorded hostname differed from os.hostname() as stale unless it came from
// Docker with a fresh heartbeat, without looking at the PID. macOS reports
// different hostnames for one machine at different times (bug 126), so a
// running server on a renamed Mac read as stale: `db --write` overwrote its
// lock, opened the databases beside it, and unlinked the lock on exit.
// ============================================================================

describe('quilltap CLI lock verdict on a hostname that differs from ours', () => {
  let dir;
  let lockPath;

  const DEAD_PID = 2147480000; // almost certainly not a live process
  const NOT_OUR_NAME = 'not-the-name-we-report-today.local';
  const ago = (ms) => new Date(Date.now() - ms).toISOString();

  function expectRefusedAndUntouched() {
    const before = fs.readFileSync(lockPath, 'utf8');
    let caught;
    try {
      acquireWriteLock(dir);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.locked).toBe(true);
    // No override: the holder's record is exactly as it was.
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(before);
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-test-'));
    lockPath = path.join(dir, 'quilltap.lock');
  });

  afterEach(() => {
    try { releaseWriteLock(dir); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is active, and --write refuses, when the PID is alive and Node-shaped (environment local)', () => {
    // The reported case: a server running on a Mac whose hostname has flipped.
    writeLock(lockPath, { pid: livePid(), hostname: NOT_OUR_NAME, environment: 'local', lastHeartbeat: ago(20_000) });

    expect(getLockStatus(dir).state).toBe('active');
    expectRefusedAndUntouched();
  });

  it('stays active on a live Node-shaped PID even when the heartbeat has gone old', () => {
    writeLock(lockPath, { pid: livePid(), hostname: NOT_OUR_NAME, environment: 'local', lastHeartbeat: ago(10 * 60_000) });

    expect(getLockStatus(dir).state).toBe('active');
    expectRefusedAndUntouched();
  });

  it.each(['local', 'electron', 'docker'])(
    'is active on a fresh heartbeat alone, whatever the environment (%s)',
    (environment) => {
      writeLock(lockPath, { pid: DEAD_PID, hostname: NOT_OUR_NAME, environment, lastHeartbeat: ago(20_000) });

      expect(getLockStatus(dir).state).toBe('active');
      expectRefusedAndUntouched();
    },
  );

  it('is stale, and claimable, once the PID is dead and the heartbeat is old', () => {
    writeLock(lockPath, { pid: DEAD_PID, hostname: NOT_OUR_NAME, environment: 'local', lastHeartbeat: ago(10 * 60_000) });

    expect(getLockStatus(dir).state).toBe('stale');
    acquireWriteLock(dir);
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid).toBe(process.pid);
  });

  it('keeps the same-hostname rule: a dead PID is stale at once, fresh heartbeat or not', () => {
    writeLock(lockPath, { pid: DEAD_PID, lastHeartbeat: ago(20_000) });

    expect(getLockStatus(dir).state).toBe('stale');
  });

  // A container whose server crashed as PID 1 leaves its lock; a later
  // `docker run … quilltap db --write` is PID 1 in its own container. The probe
  // of PID 1 finds the CLI itself, which used to read as a live Node holder
  // forever (and `--lock-clean` refused too). The heartbeat decides instead.
  it('does not take a lock carrying its own PID number under another hostname for a live holder', () => {
    writeLock(lockPath, { hostname: NOT_OUR_NAME, environment: 'docker', lastHeartbeat: ago(10 * 60_000) });

    const status = getLockStatus(dir);
    expect(status.state).toBe('stale');
    acquireWriteLock(dir);
    const claimed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    expect(claimed.hostname).toBe(os.hostname());
    expect(claimed.history.some((h) => h.event === 'stale-claimed')).toBe(true);
  });

  it('still holds a lock carrying its own PID number under another hostname while its heartbeat is fresh', () => {
    writeLock(lockPath, { hostname: NOT_OUR_NAME, environment: 'docker', lastHeartbeat: ago(20_000) });

    expect(getLockStatus(dir).state).toBe('active');
    expectRefusedAndUntouched();
  });

  it('calls a lock carrying its own PID number under its own hostname stale: its writer is gone', () => {
    writeLock(lockPath, { startedAt: '2020-01-01T00:00:00.000Z', lastHeartbeat: ago(20_000) });

    const status = getLockStatus(dir);
    expect(status.state).toBe('stale');
    expect(status.reason).toMatch(/this process's own/);
  });

  it('reports a lock file that is JSON but not a lock record as corrupt, without throwing', () => {
    fs.writeFileSync(lockPath, 'null');
    expect(getLockStatus(dir)).toEqual({ state: 'corrupt', lockPath });
  });
});

// ============================================================================
// The shared verdict table. The same rows run against the server's decision in
// __tests__/unit/lib/database/instance-lock.test.ts.
// ============================================================================

describe('quilltap CLI lock predicate vs. the shared verdict table', () => {
  const fixture = require('../../lib/database/instance-lock-verdicts.fixture.json');
  const lockHelpers = require(path.join(QUILLTAP_PKG, 'lib', 'lock-helpers'));

  const assess = (row) => lockHelpers.assessLockRecord(row.lock, {
    hostname: fixture.hostname,
    askerPid: row.askerPid,
    pidAlive: row.pidAlive,
    looksLikeNode: row.looksLikeNode,
    now: new Date(row.now).getTime(),
  });

  it('uses the freshness window the table was written for', () => {
    expect(lockHelpers.HEARTBEAT_FRESH_MS).toBe(fixture.heartbeatFreshMs);
  });

  it('has no rows on which the CLI and the server are allowed to differ', () => {
    expect(Object.keys(fixture).sort()).toEqual(['about', 'agreed', 'heartbeatFreshMs', 'hostname']);
  });

  it.each(fixture.agreed.map((row) => [row.name, row]))('%s', (_name, row) => {
    expect(assess(row).state).toBe(row.expected);
  });

  it('never returns a verdict outside active / suspect / stale, and always says why', () => {
    for (const row of fixture.agreed) {
      const verdict = assess(row);
      expect(['active', 'suspect', 'stale']).toContain(verdict.state);
      expect(typeof verdict.reason).toBe('string');
      expect(verdict.reason.length).toBeGreaterThan(0);
    }
  });

  it('says why it calls a reused same-host PID stale', () => {
    const verdict = lockHelpers.assessLockRecord(
      { pid: 4242, hostname: fixture.hostname, lastHeartbeat: '2026-06-01T08:00:00.000Z' },
      { hostname: fixture.hostname, askerPid: 990001, pidAlive: true, looksLikeNode: false, now: new Date('2026-06-01T12:00:00.000Z').getTime() },
    );

    expect(verdict.state).toBe('stale');
    expect(verdict.reason).toMatch(/PID 4242 is alive but does not look like a Quilltap process/);
    expect(verdict.reason).toMatch(/no recent heartbeat/);
  });

  it('getLockStatus is that predicate applied to the file on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-test-'));
    try {
      const lockPath = path.join(dir, 'quilltap.lock');
      // A live Node process that is not us, so no probe needs faking.
      writeLock(lockPath, { pid: livePid(), hostname: 'some-other-name.local' });
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));

      const status = getLockStatus(dir);
      const verdict = lockHelpers.assessLock(lock, os.hostname());

      expect(status).toEqual({ state: verdict.state, lock, lockPath, reason: verdict.reason });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// "Is this lock mine" is PID + startedAt, the way the server decides it — not
// hostname, which can change under a long `db --repl --write` session.
// ============================================================================

describe('quilltap CLI write-lock ownership', () => {
  let dir;
  let lockPath;

  const readLock = () => JSON.parse(fs.readFileSync(lockPath, 'utf8'));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-test-'));
    lockPath = path.join(dir, 'quilltap.lock');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    try { releaseWriteLock(dir); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('still releases its lock after the OS hostname changes', () => {
    acquireWriteLock(dir);
    jest.spyOn(os, 'hostname').mockReturnValue('renamed-by-the-os.local');

    releaseWriteLock(dir);

    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('keeps heartbeating its lock after the OS hostname changes', () => {
    jest.useFakeTimers();
    acquireWriteLock(dir);
    const acquired = readLock();
    jest.spyOn(os, 'hostname').mockReturnValue('renamed-by-the-os.local');

    jest.advanceTimersByTime(60_000);
    const firstBeat = readLock();
    jest.advanceTimersByTime(60_000);
    const secondBeat = readLock();

    const at = (lock) => new Date(lock.lastHeartbeat).getTime();
    expect(at(firstBeat)).toBeGreaterThan(at(acquired));
    expect(at(secondBeat)).toBeGreaterThan(at(firstBeat));
    // Still our record: nothing but the heartbeat and the hostname label moved.
    expect(secondBeat.pid).toBe(process.pid);
    expect(secondBeat.startedAt).toBe(acquired.startedAt);
  });

  it('stops heartbeating, and does not release, once another process has taken the lock', () => {
    jest.useFakeTimers();
    acquireWriteLock(dir);
    const theirs = { ...readLock(), pid: 2147480000, startedAt: '2031-01-01T00:00:00.000Z' };
    fs.writeFileSync(lockPath, JSON.stringify(theirs));

    jest.advanceTimersByTime(180_000);
    expect(readLock()).toEqual(theirs);

    releaseWriteLock(dir);
    expect(readLock()).toEqual(theirs);
  });

  it('does not release a record it did not write, even one carrying its own PID and hostname', () => {
    // A leftover from an earlier process that happened to have our PID.
    writeLock(lockPath, { startedAt: '2020-01-01T00:00:00.000Z' });
    const before = fs.readFileSync(lockPath, 'utf8');

    releaseWriteLock(dir);

    expect(fs.readFileSync(lockPath, 'utf8')).toBe(before);
  });

  it('creates the lock whole: no temp file is left beside it', () => {
    acquireWriteLock(dir);

    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
    expect(readLock().pid).toBe(process.pid);
  });
});

// ============================================================================
// Claiming a stale lock is exclusive (#423).
//
// claimStaleLock() used to rename its record over the lock. Two writers that
// read the same stale record (or a writer and a server starting) both renamed
// their own in and both went on to open the database read-write. The claim now
// runs under the mutex the server uses, and re-reads the lock under it.
// ============================================================================

describe('quilltap CLI write-lock: claiming a stale lock is exclusive (#423)', () => {
  const DEAD_PID = 2147480000; // almost certainly not a live process
  const LOCK_HELPERS = path.join(QUILLTAP_PKG, 'lib', 'lock-helpers');
  const { claimMutexPathFor, CORRUPT_LOCK_SETTLE_MS } = require(LOCK_HELPERS);
  let dir;
  let lockPath;
  let mutexPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-claim-'));
    lockPath = path.join(dir, 'quilltap.lock');
    mutexPath = claimMutexPathFor(lockPath);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    try { releaseWriteLock(dir); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const readLock = () => JSON.parse(fs.readFileSync(lockPath, 'utf8'));

  function writeStaleLock() {
    writeLock(lockPath, {
      pid: DEAD_PID,
      startedAt: '2020-01-01T00:00:00.000Z',
      lastHeartbeat: '2020-01-01T00:00:00.000Z',
    });
    return fs.readFileSync(lockPath, 'utf8');
  }

  function attempt() {
    try {
      acquireWriteLock(dir);
      return undefined;
    } catch (err) {
      return err;
    }
  }

  /** Run `during` as the first claimer is about to rename its record over the lock. */
  function atTheRename(during) {
    const realRename = fs.renameSync;
    let fired = false;
    return jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === lockPath && !fired) {
        fired = true;
        during();
      }
      return realRename(from, to);
    });
  }

  /** Run `during` just before the first claimer takes the claim mutex. */
  function beforeTheMutex(during) {
    const realLink = fs.linkSync;
    let fired = false;
    return jest.spyOn(fs, 'linkSync').mockImplementation((from, to) => {
      if (to === mutexPath && !fired) {
        fired = true;
        during();
      }
      return realLink(from, to);
    });
  }

  it('uses the claim mutex the server uses', () => {
    expect(mutexPath).toBe(path.join(dir, 'quilltap.lock.claim'));
    expect(CORRUPT_LOCK_SETTLE_MS).toBe(5000);
  });

  it('lets one of two claimers of the same stale record have it, with the rename interleaved', () => {
    writeStaleLock();
    let second = 'never ran';
    const rename = atTheRename(() => {
      // A second process (really one, with its own PID) that read the same
      // stale record, arriving where it used to rename its own record in.
      second = spawnSync(
        process.execPath,
        [
          '-e',
          'const h = require(process.argv[1]);' +
          'try { h.acquireWriteLock(process.argv[2]); process.stdout.write("CLAIMED"); }' +
          'catch (e) { process.stdout.write("REFUSED locked=" + Boolean(e.locked) + " " + e.message); }',
          LOCK_HELPERS,
          dir,
        ],
        { encoding: 'utf8' },
      );
    });

    const first = attempt();

    // Exactly one of them holds the lock.
    expect(first).toBeUndefined();
    expect(second.stderr).toBe('');
    expect(second.stdout).toMatch(/^REFUSED locked=true /);
    expect(second.stdout).toMatch(/taking over the instance lock/);
    expect(rename.mock.calls.filter(([, to]) => to === lockPath)).toHaveLength(1);
    const lock = readLock();
    expect(lock.pid).toBe(process.pid);
    expect(lock.history.map((h) => h.event)).toEqual(['stale-detected', 'stale-claimed']);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('does not replace a record another process claimed after this one judged the lock stale', () => {
    writeStaleLock();
    let theirs;
    beforeTheMutex(() => {
      writeLock(lockPath, { pid: livePid() });
      theirs = fs.readFileSync(lockPath, 'utf8');
    });

    const err = attempt();

    expect(err).toBeDefined();
    expect(err.locked).toBe(true);
    expect(err.message).toMatch(/currently in use/);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(theirs);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('removes a claim mutex left behind once it has settled, and claims the stale lock', () => {
    writeStaleLock();
    fs.writeFileSync(mutexPath, '{"pid":4242,"token":"gone"}\n');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(mutexPath, aMinuteAgo, aMinuteAgo);

    expect(attempt()).toBeUndefined();

    expect(readLock().pid).toBe(process.pid);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });

  it('leaves a fresh claim mutex, and the lock with it, to the process mid-claim', () => {
    const stale = writeStaleLock();
    const theirMutex = '{"pid":4242,"token":"live"}\n';
    fs.writeFileSync(mutexPath, theirMutex);

    const err = attempt();

    expect(err).toBeDefined();
    expect(err.locked).toBe(true);
    expect(err.message).toMatch(/taking over the instance lock/);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(stale);
    expect(fs.readFileSync(mutexPath, 'utf8')).toBe(theirMutex);
  });

  it('claims through the mutex on a filesystem without hard links', () => {
    writeStaleLock();
    jest.spyOn(fs, 'linkSync').mockImplementation(() => {
      const err = new Error('EPERM: operation not permitted, link');
      err.code = 'EPERM';
      throw err;
    });

    expect(attempt()).toBeUndefined();

    expect(readLock().pid).toBe(process.pid);
    expect(fs.readdirSync(dir)).toEqual(['quilltap.lock']);
  });
});
