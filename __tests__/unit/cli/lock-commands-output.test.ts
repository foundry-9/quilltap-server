/**
 * @jest-environment node
 *
 * What `quilltap db --lock-status`, `--lock-clean` and `--lock-override` print,
 * case by case.
 *
 * These three commands read the lock through the same predicate that gates the
 * CLI's writers (`assessLock` in packages/quilltap/lib/lock-helpers.js). They
 * were written against a private copy of it in bin/quilltap.js; this file pins
 * their output so that moving them onto the shared one changed nothing an
 * operator sees. It drives the real binary and reads what comes back, like
 * lock-clean-refusal.test.ts beside it (which owns the `--lock-clean` refusal
 * wording).
 *
 * Guards:
 *   - packages/quilltap/bin/quilltap.js (handleLockCommand)
 *   - packages/quilltap/lib/lock-helpers.js (assessLock)
 */

import { execFileSync, spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const CLI = path.join(process.cwd(), 'packages', 'quilltap', 'bin', 'quilltap.js');

/** A PID that cannot be alive. */
const DEAD_PID = 2147480000;
/** A name this machine does not report. */
const OTHER_NAME = 'not-the-name-we-report-today.local';

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe;

let dataDir: string;
let lockPath: string;

interface LockFields {
  pid?: number;
  hostname?: string;
  environment?: string;
  heartbeatAgoMs?: number | null;
  port?: number;
  history?: unknown[];
}

function writeLock({
  pid = DEAD_PID,
  hostname = os.hostname(),
  environment = 'local',
  heartbeatAgoMs = 10 * 60_000,
  port,
  history = [],
}: LockFields = {}) {
  fs.writeFileSync(
    lockPath,
    JSON.stringify({
      pid,
      hostname,
      environment,
      processTitle: 'quilltap-web',
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      ...(heartbeatAgoMs === null
        ? {}
        : { lastHeartbeat: new Date(Date.now() - heartbeatAgoMs).toISOString() }),
      ...(port === undefined ? {} : { port }),
      history,
    })
  );
}

/** Run the real CLI and return what the operator would see, exit code included. */
function run(flag: '--lock-status' | '--lock-clean' | '--lock-override'): { output: string; status: number } {
  try {
    const output = execFileSync(process.execPath, [CLI, '--data-dir', dataDir, 'db', flag], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { output, status: 0 };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; status?: number };
    return { output: `${e.stdout ?? ''}${e.stderr ?? ''}`, status: e.status ?? -1 };
  }
}

const lockExists = () => fs.existsSync(lockPath);

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-lock-cmd-'));
  fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
  lockPath = path.join(dataDir, 'data', 'quilltap.lock');
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('quilltap db --lock-status', () => {
  it('says so when there is no lock', () => {
    const { output, status } = run('--lock-status');

    expect(status).toBe(0);
    expect(output).toContain('No instance lock found. Database is not currently claimed.');
    expect(output).toContain(`Lock path: ${lockPath}`);
  });

  it('reports a live Node process on this host as ACTIVE, confirmed running', () => {
    // Our own process: alive, and a real node binary.
    writeLock({ pid: process.pid, heartbeatAgoMs: 20_000, port: 3005 });

    const { output, status } = run('--lock-status');

    expect(status).toBe(0);
    expect(output).toContain('Instance Lock Status: \x1b[32mACTIVE\x1b[0m (process confirmed running)');
    expect(output).toContain(`  PID:          ${process.pid}`);
    expect(output).toContain(`  Hostname:     ${os.hostname()} (this host)`);
    expect(output).toContain('  Environment:  local');
    expect(output).toContain('  Port:         3005');
    expect(output).toContain(`  Lock file:    ${lockPath}`);
    expect(lockExists()).toBe(true);
  });

  it('reports a live Node process as ACTIVE when only the recorded hostname differs (bug 126)', () => {
    writeLock({ pid: process.pid, hostname: OTHER_NAME, heartbeatAgoMs: 20_000 });

    const { output } = run('--lock-status');

    expect(output).toContain('Instance Lock Status: \x1b[32mACTIVE\x1b[0m (process confirmed running)');
    expect(output).toContain(
      `  Hostname:     ${OTHER_NAME} (recorded name differs from ours: ${os.hostname()})`
    );
  });

  it('flags an old heartbeat on a live process as a possible hang', () => {
    writeLock({ pid: process.pid, heartbeatAgoMs: 10 * 60_000 });

    const { output } = run('--lock-status');

    expect(output).toContain('ACTIVE\x1b[0m (process confirmed running)');
    expect(output).toContain('  Heartbeat:    \x1b[33m10m ago (stale — process may be hung)\x1b[0m');
  });

  it('reports a fresh heartbeat over a dead PID as ACTIVE by heartbeat', () => {
    writeLock({ heartbeatAgoMs: 82_000 });

    const { output } = run('--lock-status');

    expect(output).toMatch(/Instance Lock Status: \x1b\[32mACTIVE\x1b\[0m \(local, heartbeat 8[2-5]s ago\)/);
    expect(output).toMatch(/ {2}Heartbeat: {4}8[2-5]s ago/);
  });

  it('reports a dead PID with an old heartbeat on this host as STALE (process dead)', () => {
    writeLock();

    const { output } = run('--lock-status');

    expect(output).toContain(
      'Instance Lock Status: \x1b[31mSTALE (process dead)\x1b[0m — will be auto-claimed on next startup'
    );
  });

  it('reports an old heartbeat under another hostname as STALE, naming the holder', () => {
    writeLock({ hostname: '2656f2de3f8a', environment: 'docker' });

    const { output } = run('--lock-status');

    expect(output).toContain(
      'Instance Lock Status: \x1b[33mSTALE (docker on 2656f2de3f8a, no recent heartbeat)\x1b[0m — will be auto-claimed on next startup'
    );
  });

  it('lists the recent history', () => {
    writeLock({
      history: [
        { event: 'acquired', pid: 4242, hostname: 'h', timestamp: '2026-06-01T09:00:00.000Z', detail: 'Clean acquisition — no prior lock' },
        { event: 'released', pid: 4242, hostname: 'h', timestamp: '2026-06-01T10:00:00.123Z' },
      ],
    });

    const { output } = run('--lock-status');

    expect(output).toContain('  Recent history (2 entries):');
    expect(output).toContain('    [2026-06-01 09:00:00Z] acquired (PID 4242) — Clean acquisition — no prior lock');
    expect(output).toContain('    [2026-06-01 10:00:00Z] released (PID 4242)');
  });

  it('says a lock file it cannot parse is corrupt, and leaves it alone', () => {
    fs.writeFileSync(lockPath, '{ "pid": 12');

    const { output, status } = run('--lock-status');

    expect(status).toBe(0);
    expect(output).toContain('Lock file exists but is corrupt or unreadable.');
    expect(output).toContain(`  Path: ${lockPath}`);
    expect(lockExists()).toBe(true);
  });
});

describe('quilltap db --lock-clean', () => {
  it('removes a corrupt lock file on its own, as `db --write` tells the operator to', () => {
    // It used to do this only alongside --lock-status, and silently did
    // nothing otherwise.
    fs.writeFileSync(lockPath, '{ "pid": 12');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, aMinuteAgo, aMinuteAgo);

    const { output, status } = run('--lock-clean');

    expect(status).toBe(0);
    expect(output).toContain(`Removed corrupt lock file: ${lockPath}`);
    expect(lockExists()).toBe(false);
  });

  it('will not remove a lock it could not read: it may be a live holder\'s', () => {
    // A directory at the lock path cannot be read as a file (EISDIR), which
    // stands in for any read error, permissions included.
    fs.mkdirSync(lockPath);

    const { output, status } = run('--lock-clean');

    expect(status).toBe(1);
    expect(output).toContain('could not be read (EISDIR), so it will not be removed');
    expect(lockExists()).toBe(true);
  });

  it('leaves a corrupt lock file written a moment ago: a process may still be creating it', () => {
    fs.writeFileSync(lockPath, '');

    const { output, status } = run('--lock-clean');

    expect(status).toBe(1);
    expect(output).toContain('another process may still be creating it');
    expect(lockExists()).toBe(true);
  });

  it('removes an old-heartbeat lock recorded under another hostname, naming the holder', () => {
    writeLock({ hostname: '2656f2de3f8a', environment: 'docker' });

    const { output, status } = run('--lock-clean');

    expect(status).toBe(0);
    expect(output).toContain(
      'Lock was held by docker on 2656f2de3f8a with no recent heartbeat. Removing stale lock.'
    );
    expect(output).toContain('Lock file removed.');
    expect(lockExists()).toBe(false);
  });

  it('refuses a live Node process whose recorded hostname differs (bug 126)', () => {
    writeLock({ pid: process.pid, hostname: OTHER_NAME, heartbeatAgoMs: 10 * 60_000 });

    const { output, status } = run('--lock-clean');

    expect(status).toBe(1);
    expect(output).toContain(`Lock is held by a live Quilltap process (PID ${process.pid}). Cannot clean.`);
    expect(lockExists()).toBe(true);
  });

  it('refuses a fresh heartbeat recorded under another hostname', () => {
    writeLock({ hostname: OTHER_NAME, heartbeatAgoMs: 82_000 });

    const { output, status } = run('--lock-clean');

    expect(status).toBe(1);
    expect(output).toMatch(/Lock heartbeat is still fresh \(8[2-5]s ago\)\. Cannot clean\./);
    expect(lockExists()).toBe(true);
  });
});

describe('quilltap db --lock-override', () => {
  it('says so when there is no lock', () => {
    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toContain('No lock file found. Nothing to override.');
  });

  it('removes a dead holder\'s lock', () => {
    writeLock();

    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toContain(`Overriding stale lock (PID ${DEAD_PID} is no longer running).`);
    expect(output).toContain('Lock file removed. Next Quilltap startup will acquire a fresh lock.');
    expect(lockExists()).toBe(false);
  });

  it('warns, then removes, when a live Quilltap process on this host holds it', () => {
    writeLock({ pid: process.pid, heartbeatAgoMs: 20_000 });

    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toContain(`WARNING: Overriding lock held by live process (PID ${process.pid}, local).`);
    expect(output).toContain('The other instance may corrupt the database if it is still writing.');
    expect(lockExists()).toBe(false);
  });

  // #410: every lock recorded under another hostname used to read as a dead
  // holder's, whatever --lock-status said about it.
  it('warns of a live holder when the lock under another hostname has a fresh heartbeat', () => {
    writeLock({ hostname: OTHER_NAME, heartbeatAgoMs: 20_000 });

    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toMatch(
      new RegExp(`WARNING: Overriding a lock that is still held — held by local instance on ${OTHER_NAME.replace(/\./g, '\\.')} \\(heartbeat 2[0-3]s ago\\)\\.`)
    );
    expect(output).toContain('The other instance may corrupt the database if it is still writing.');
    expect(output).not.toContain('is no longer running');
    expect(lockExists()).toBe(false);
  });

  it('warns of a live holder when a live Quilltap process wrote the lock under another hostname', () => {
    writeLock({ pid: process.pid, hostname: OTHER_NAME, heartbeatAgoMs: 10 * 60_000 });

    const { output } = run('--lock-override');

    expect(output).toContain(`WARNING: Overriding lock held by live process (PID ${process.pid}, local).`);
    expect(output).not.toContain('is no longer running');
  });

  it('calls a lock under another hostname with an old heartbeat and a dead PID stale', () => {
    writeLock({ hostname: '2656f2de3f8a', environment: 'docker' });

    const { output } = run('--lock-override');

    expect(output).toContain('Overriding stale lock (held by 2656f2de3f8a but no recent heartbeat).');
    expect(output).not.toContain('WARNING');
  });
});

// A live process that is plainly not Node, for the "PID reused" arms.
describeOnPosix('a lock whose PID now belongs to something that is not Quilltap', () => {
  let stranger: ChildProcess;

  beforeAll(() => {
    stranger = spawn('sleep', ['120'], { stdio: 'ignore' });
  });

  afterAll(() => {
    stranger.kill('SIGKILL');
  });

  it('--lock-status calls it SUSPECT while the heartbeat is fresh', () => {
    writeLock({ pid: stranger.pid, heartbeatAgoMs: 20_000 });

    const { output } = run('--lock-status');

    expect(output).toMatch(
      /Instance Lock Status: \x1b\[33mSUSPECT\x1b\[0m \(PID alive but does not look like Quilltap — possible PID reuse; heartbeat 2[0-3]s ago\) — will be auto-claimed once the heartbeat is 5 minutes stale/
    );
  });

  it('--lock-status calls it STALE once the heartbeat is old: the server claims it (#407)', () => {
    writeLock({ pid: stranger.pid });

    const { output } = run('--lock-status');

    expect(output).toContain(
      'Instance Lock Status: \x1b[33mSTALE (PID alive but does not look like Quilltap, and no recent heartbeat — PID reused)\x1b[0m — will be auto-claimed on next startup'
    );
    // A reused PID is not a hung server.
    expect(output).not.toContain('process may be hung');
  });

  it('--lock-clean removes it, saying why', () => {
    writeLock({ pid: stranger.pid });

    const { output, status } = run('--lock-clean');

    expect(status).toBe(0);
    expect(output).toContain(
      `Lock references PID ${stranger.pid} which is alive but does NOT look like a Quilltap process.`
    );
    expect(output).toContain('This is likely a stale lock with a reused PID. Removing.');
    expect(lockExists()).toBe(false);
  });

  it('--lock-override calls it stale once the heartbeat is old, and removes it', () => {
    writeLock({ pid: stranger.pid });

    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toContain(
      `Overriding stale lock (PID ${stranger.pid} is alive but does not look like a Quilltap process, and the lock has no recent heartbeat — the PID has been reused).`
    );
    expect(lockExists()).toBe(false);
  });

  it('--lock-override warns, then removes it, while the heartbeat is fresh', () => {
    // It used to refuse here and tell the operator to "verify manually",
    // leaving no command that would clear the lock (#407, #410).
    writeLock({ pid: stranger.pid, heartbeatAgoMs: 20_000 });

    const { output, status } = run('--lock-override');

    expect(status).toBe(0);
    expect(output).toMatch(
      new RegExp(`WARNING: Overriding a lock whose PID ${stranger.pid} is alive but does not look like a Quilltap process, with a heartbeat only 2[0-3]s old\\.`)
    );
    expect(output).toContain('The PID has probably been reused');
    expect(lockExists()).toBe(false);
  });
});

// P4: --lock-clean and --lock-override remove the lock under the claim mutex
// the server takes, so a server claiming the lock at that moment cannot have
// its fresh lock deleted from under it.
describe('removing the lock respects the claim mutex', () => {
  /** A claim mutex another process has just taken (fresh, so not abandoned). */
  function holdClaimMutex() {
    fs.writeFileSync(
      `${lockPath}.claim`,
      JSON.stringify({ pid: DEAD_PID, hostname: os.hostname(), token: 'x', createdAt: new Date().toISOString() }) + '\n',
    );
  }

  it('--lock-clean leaves the lock while another process is mid-claim', () => {
    writeLock();
    holdClaimMutex();

    const { output, status } = run('--lock-clean');

    expect(status).toBe(1);
    expect(output).toContain('Another process is claiming the lock right now');
    expect(lockExists()).toBe(true);
  });

  it('--lock-override leaves the lock while another process is mid-claim', () => {
    writeLock();
    holdClaimMutex();

    const { output, status } = run('--lock-override');

    expect(status).toBe(1);
    expect(output).toContain('Another process is claiming the lock right now');
    expect(lockExists()).toBe(true);
  });

  it('lets the claim mutex go after removing a stale lock', () => {
    writeLock();

    const { status } = run('--lock-clean');

    expect(status).toBe(0);
    expect(lockExists()).toBe(false);
    expect(fs.existsSync(`${lockPath}.claim`)).toBe(false);
  });
});
