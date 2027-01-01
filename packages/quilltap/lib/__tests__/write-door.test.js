/**
 * The write door (lib/write-door.js): the lock is held during the work and,
 * however the work ends, the connections are closed and the lock is released
 * after them.
 *
 * The lock file here is real, but the database is the unit suite's mock: no
 * version can be read from it, and it takes no notice of a read-only open.
 * With the real driver, __tests__/integration/packages/quilltap/
 * exit-codes.integration.test.js holds the version check, that it comes after
 * the lock, and what each command does.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { withWriteSession, withInstanceLockOnly } = require('../write-door');

// acquireWriteLock hooks exit and termination signals; take them off again.
const HOOKED_EVENTS = ['exit', 'SIGINT', 'SIGTERM'];
let listenersBefore;
let root;
let target;
let lockPath;

beforeEach(() => {
  listenersBefore = new Map(HOOKED_EVENTS.map((event) => [event, process.listeners(event)]));
  // The three files only have to be there: the mock driver reads nothing from them.
  // (A fixture made with the real driver exists only where the CLI package is installed.)
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-write-door-'));
  target = { dataDir: path.join(root, 'data'), pepper: null };
  fs.mkdirSync(target.dataDir);
  for (const file of ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db']) {
    fs.writeFileSync(path.join(target.dataDir, file), '');
  }
  lockPath = path.join(target.dataDir, 'quilltap.lock');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  for (const [event, kept] of listenersBefore) {
    for (const listener of process.listeners(event)) {
      if (!kept.includes(listener)) process.removeListener(event, listener);
    }
  }
});

const change = (work) => withWriteSession(target, { purpose: 'change' }, work);

/** Record, each time `db` is closed, whether the lock is still held then. */
function lockHeldAtClose(db, held) {
  const close = db.close.bind(db);
  db.close = () => {
    held.push(fs.existsSync(lockPath));
    return close();
  };
}

it('holds the lock during the work, and closes every connection before it lets go', async () => {
  const dbs = [];
  const held = [];
  const answer = await change(async ({ openForWrite }) => {
    for (const which of ['main', 'llm-logs', 'mount-index']) dbs.push(openForWrite(which));
    dbs.forEach((db) => lockHeldAtClose(db, held));
    await new Promise((resolve) => setImmediate(resolve));
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid).toBe(process.pid);
    expect(dbs.map((db) => db.open)).toEqual([true, true, true]);
    return 'done';
  });
  expect(answer).toBe('done');
  expect(dbs.map((db) => db.open)).toEqual([false, false, false]);
  expect(held).toEqual([true, true, true]);
  expect(fs.existsSync(lockPath)).toBe(false);
});

it('does the same when the work throws, and passes its error on', async () => {
  let db;
  const held = [];
  await expect(change(({ openForWrite }) => {
    db = openForWrite('main');
    lockHeldAtClose(db, held);
    throw new Error('the work failed');
  })).rejects.toThrow('the work failed');
  expect(db.open).toBe(false);
  expect(held).toEqual([true]);
  expect(fs.existsSync(lockPath)).toBe(false);
});

it('a database that is not there is NOT_FOUND, or null when it need not be', async () => {
  fs.rmSync(path.join(target.dataDir, 'quilltap-mount-index.db'));
  await change(({ openForWrite }) => {
    expect(openForWrite('mount-index', { mustExist: false })).toBeNull();
    expect(() => openForWrite('mount-index')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

it('a lock that cannot be read is an error, and the work does not run', async () => {
  fs.writeFileSync(lockPath, 'not a lock');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(lockPath, old, old);
  const work = jest.fn();
  for (const run of [change(work), withInstanceLockOnly(target.dataDir, work)]) {
    await expect(run).rejects.toMatchObject({ name: 'CliError', code: 'ERROR' });
  }
  expect(work).not.toHaveBeenCalled();
  expect(fs.readFileSync(lockPath, 'utf8')).toBe('not a lock');
});

it('a purpose it does not know is refused before the lock is claimed', async () => {
  await expect(withWriteSession(target, { purpose: 'look' }, jest.fn())).rejects.toThrow('Unknown purpose');
  expect(fs.existsSync(lockPath)).toBe(false);
});
