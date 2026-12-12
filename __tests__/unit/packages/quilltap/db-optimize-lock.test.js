/**
 * @jest-environment node
 *
 * `quilltap db optimize` VACUUMs every database, so it is a writer: it must
 * hold the instance lock for the whole run, as `maintenance run` does, not
 * merely check that nobody holds it (a server starting between the check and
 * the VACUUM would open the database beside it).
 *
 * The data directory holds no databases, so every target is skipped; the
 * "Skipping …" line is printed while the run is under way, which is when the
 * lock must be ours.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const { runVerb, makeCtx } = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
const { parse, contextFor } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));

// optimize is destructive (spec §5.5): these runs carry --write, and the
// dispatcher's context answers its guard. Without --write it changes
// nothing (guards.integration.test.js).
const LINE = ['db', 'optimize', '--write'];

// acquireWriteLock hooks exit and termination signals; take them off again.
const HOOKED_EVENTS = ['exit', 'SIGINT', 'SIGTERM'];
let listenersBefore;
let liveHolder;
let dir;
let lockPath;

beforeAll(() => {
  liveHolder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
});
afterAll(() => {
  liveHolder.kill();
});

beforeEach(() => {
  listenersBefore = new Map(HOOKED_EVENTS.map((event) => [event, process.listeners(event)]));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-optimize-lock-'));
  lockPath = path.join(dir, 'quilltap.lock');
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [event, kept] of listenersBefore) {
    for (const listener of process.listeners(event)) {
      if (!kept.includes(listener)) process.removeListener(event, listener);
    }
  }
});

describe('quilltap db optimize and the instance lock', () => {
  it('holds the lock while it runs and releases it after', async () => {
    const heldDuringRun = [];
    jest.spyOn(console, 'log').mockImplementation(() => {
      if (!fs.existsSync(lockPath)) {
        heldDuringRun.push(false);
        return;
      }
      const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      heldDuringRun.push(lock.pid === process.pid);
    });

    await runVerb('optimize', parse(LINE), makeCtx(dir, 'unused', contextFor(LINE)));

    expect(heldDuringRun.length).toBeGreaterThan(0);
    expect(heldDuringRun.every(Boolean)).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('refuses while a live instance holds the lock, and leaves its lock alone', async () => {
    const now = new Date().toISOString();
    const record = {
      pid: liveHolder.pid,
      hostname: os.hostname(),
      startedAt: now,
      lastHeartbeat: now,
      environment: 'local',
      processTitle: 'node',
      processArgv0: process.argv[0],
      history: [],
    };
    fs.writeFileSync(lockPath, JSON.stringify(record, null, 2));
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});

    await expect(runVerb('optimize', parse(LINE), makeCtx(dir, 'unused', contextFor(LINE)))).rejects.toThrow(/in use/);

    expect(log).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid).toBe(liveHolder.pid);
  });
});
