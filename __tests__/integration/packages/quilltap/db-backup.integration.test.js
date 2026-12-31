/**
 * Round-trip integration test for `quilltap db backup`.
 *
 * Creates a tiny encrypted SQLite database, runs cmdBackup against it, and
 * verifies the snapshot opens with the same encryption key and yields the
 * same row data.
 *
 * Lives under __tests__/unit/ so the standard `npm test` run picks it up,
 * but it touches the real `better-sqlite3-multiple-ciphers` binding rather
 * than a mock.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { randomBytes } = require('crypto');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      // Root package.json aliases better-sqlite3-multiple-ciphers as better-sqlite3, so
      // in CI (where only the root install runs) the driver lives at
      // <root>/node_modules/better-sqlite3. Require by absolute path so the jest
      // moduleNameMapper that mocks 'better-sqlite3' for the rest of the suite does
      // not intercept this load — we want the real native binding here.
      return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}

function makeTempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-backup-test-'));
}

function makeEncryptedDb(dataDir, pepperBase64, filename) {
  const dbPath = path.join(dataDir, filename);
  const Database = loadDriver();
  const db = new Database(dbPath);
  const keyHex = Buffer.from(pepperBase64, 'base64').toString('hex');
  db.pragma(`key = "x'${keyHex}'"`);
  db.exec('CREATE TABLE marker (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
  db.prepare('INSERT INTO marker (id, label) VALUES (?, ?)').run(1, 'hello-backup');
  db.close();
}

function readMarker(dbPath, pepperBase64) {
  const Database = loadDriver();
  const db = new Database(dbPath, { readonly: true });
  const keyHex = Buffer.from(pepperBase64, 'base64').toString('hex');
  db.pragma(`key = "x'${keyHex}'"`);
  const row = db.prepare('SELECT label FROM marker WHERE id = 1').get();
  db.close();
  return row && row.label;
}

/** Run `db backup main --json`; a failure carries its per-target report, so show it. */
async function runBackup(runVerb, parse, outDir, ctx) {
  try {
    await runVerb('backup', parse(['db', 'backup', 'main', '--out', outDir, '--json']), ctx);
  } catch (err) {
    if (err && err.details) err.message += `\n${JSON.stringify(err.details, null, 2)}`;
    throw err;
  }
}

describe('cmdBackup round trip', () => {
  let dataDir;
  let pepper;

  beforeEach(() => {
    dataDir = makeTempDataDir();
    pepper = randomBytes(32).toString('base64');
  });

  afterEach(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  });

  it('snapshots an encrypted DB and the snapshot opens with the same key', async () => {
    makeEncryptedDb(dataDir, pepper, 'quilltap.db');
    // Backup uses ctx.openMain/openLogs/openMounts and looks for the three DBs in dataDir.
    // We only care about the main DB for this round-trip test; create empty placeholders
    // for the other two so cmdBackup's iteration sees them and skips them (or copies them).
    // Actually cmdBackup just skips files that don't exist, so only quilltap.db is needed.

    const { runVerb, makeCtx } = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
    const { parse } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));
    const ctx = makeCtx(dataDir, pepper);

    const outDir = path.join(dataDir, 'snapshot');
    // Suppress the verb's console + stdout output during the test.
    const log = console.log;
    const w = process.stdout.write.bind(process.stdout);
    console.log = () => {};
    process.stdout.write = () => true;
    try {
      await runBackup(runVerb, parse, outDir, ctx);
    } finally {
      console.log = log;
      process.stdout.write = w;
    }

    const snapPath = path.join(outDir, 'quilltap.db');
    expect(fs.existsSync(snapPath)).toBe(true);
    expect(fs.statSync(snapPath).size).toBeGreaterThan(0);

    const label = readMarker(snapPath, pepper);
    expect(label).toBe('hello-backup');
  });

  it('refuses to open the snapshot with the wrong key', async () => {
    makeEncryptedDb(dataDir, pepper, 'quilltap.db');
    const { runVerb, makeCtx } = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
    const { parse } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));
    const ctx = makeCtx(dataDir, pepper);

    const outDir = path.join(dataDir, 'snapshot');
    const log = console.log;
    const w = process.stdout.write.bind(process.stdout);
    console.log = () => {};
    process.stdout.write = () => true;
    try {
      await runBackup(runVerb, parse, outDir, ctx);
    } finally {
      console.log = log;
      process.stdout.write = w;
    }

    const snapPath = path.join(outDir, 'quilltap.db');
    const wrongKey = randomBytes(32).toString('base64');
    expect(() => readMarker(snapPath, wrongKey)).toThrow();
  });

  // SQLITE_WAL_MODE=true: a commit is in the write-ahead log until it is merged.
  it.each(['wal', 'truncate'])('holds every commit, one just made beside an open writer included (journal_mode=%s)', async (mode) => {
    makeEncryptedDb(dataDir, pepper, 'quilltap.db');
    const Database = loadDriver();
    const writer = new Database(path.join(dataDir, 'quilltap.db'));
    writer.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
    expect(writer.pragma(`journal_mode = ${mode}`, { simple: true })).toBe(mode);
    if (mode === 'wal') writer.pragma('wal_checkpoint(TRUNCATE)');
    writer.prepare('UPDATE marker SET label = ? WHERE id = 1').run('just now');
    if (mode === 'wal') expect(fs.statSync(path.join(dataDir, 'quilltap.db-wal')).size).toBeGreaterThan(0);

    const { runVerb, makeCtx } = require(path.join(QUILLTAP_PKG, 'lib', 'db-commands'));
    const { parse } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));
    const outDir = path.join(dataDir, "snap'shot"); // a quote in the path, too
    const written = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logged = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runBackup(runVerb, parse, outDir, makeCtx(dataDir, pepper));
    } finally {
      written.mockRestore();
      logged.mockRestore();
      writer.close();
    }

    const snapPath = path.join(outDir, 'quilltap.db');
    expect(readMarker(snapPath, pepper)).toBe('just now');
    expect(() => readMarker(snapPath, randomBytes(32).toString('base64'))).toThrow();
  });
});

/**
 * S16.P4: beside a running server the server makes the copies, and the command
 * never opens the live files; with none running it claims the instance lock.
 * The database here has no key (no `.dbkey`), so the line runs through the
 * real dispatcher. The lock names a child process, because a lock under the
 * asker's own PID is never a live one.
 */
describe('db backup and the instance lock', () => {
  const { spawn } = require('child_process');
  const { runLine } = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'invoke'));
  const stub = require(path.join(QUILLTAP_PKG, 'lib', '__tests__', 'helpers', 'server-stub'));
  const FOLDER = '2026-12-31T10-20-30';
  const realFetch = global.fetch;

  let root;
  let dataDir;
  let holder;
  let live;
  let copyBytes;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-backup-lock-'));
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const Database = loadDriver();
    live = new Database(path.join(dataDir, 'quilltap.db'));
    live.exec("CREATE TABLE marker (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO marker VALUES (1, 'live')");
    copyBytes = fs.readFileSync(path.join(dataDir, 'quilltap.db'));
  });

  afterEach(async () => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
    live.close();
    if (holder) {
      const gone = new Promise((resolve) => holder.once('exit', resolve));
      holder.kill('SIGKILL');
      await gone;
      holder = null;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** A lock held by a live process that says it listens on a port. */
  function holdLock() {
    holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    waitUntilNamed(holder.pid);
    return stub.writeServerLock(root, { pid: holder.pid, port: 39999 });
  }

  /**
   * On Linux a lock's holder is known by its command line in /proc, and that
   * is empty for a moment after a process is started: `spawn` returns before
   * the new program's arguments are in place. A lock written in that moment
   * names a holder that does not yet look like Node, and the CLI answers
   * "locked" (exit 5). A real server has run long before its lock is read.
   */
  function waitUntilNamed(pid) {
    if (process.platform !== 'linux') return;
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      try {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0]) return;
      } catch { /* not there yet */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }

  /** Answer the snapshot action as the server does, writing `files` into its folder. */
  function serveSnapshot(lock, answer) {
    global.fetch = stub.fetchWithStatus(lock, async (url, init) => {
      const { status = 200, body } = answer(JSON.parse(init.body));
      return stub.jsonResponse(status, body);
    });
  }

  function writeServerCopy(folder = FOLDER, bytes = copyBytes) {
    const dir = path.join(dataDir, 'backups', folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'quilltap.db'), bytes);
  }

  const oneCopy = () => {
    writeServerCopy();
    return { body: { folder: FOLDER, copies: [{ database: 'main', file: 'quilltap.db', sizeBytes: copyBytes.length, durationMs: 4 }] } };
  };

  /** What the server does while the command runs: nobody else can open the file at all. */
  const holdDatabase = () => live.exec('BEGIN EXCLUSIVE');

  const backup = (...extra) => runLine(['db', 'backup', 'main', '--data-dir', root, '--json', ...extra]);

  it('asks the running server for the copy, and does not open the live database', async () => {
    serveSnapshot(holdLock(), oneCopy);
    holdDatabase();

    const r = await backup();

    expect(r.json).toMatchObject({ ok: true, data: { summary: { ok: 1, total: 1 } } });
    expect(r.code).toBe(0);
    const calls = stub.apiCalls(global.fetch);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('http://localhost:39999/api/v1/system/backup?action=snapshot');
    expect(calls[0][1].method).toBe('POST');
    // No path: the server chooses where it writes.
    expect(JSON.parse(calls[0][1].body)).toEqual({ databases: ['main'] });
    expect(r.json.data.destDir).toBe(path.join(dataDir, 'backups', FOLDER));
    expect(r.json.data.results[0]).toMatchObject({ ok: true, durationMs: 4, dest: path.join(dataDir, 'backups', FOLDER, 'quilltap.db') });
  });

  it('moves the server\'s copy to --out, and leaves no folder behind', async () => {
    serveSnapshot(holdLock(), oneCopy);
    holdDatabase();
    const outDir = path.join(root, 'elsewhere');

    const r = await backup('--out', outDir);

    expect(r.code).toBe(0);
    expect(r.json.data.destDir).toBe(outDir);
    expect(fs.readdirSync(outDir)).toEqual(['quilltap.db']);
    expect(fs.existsSync(path.join(dataDir, 'backups', FOLDER))).toBe(false);
  });

  it('asks for nothing when --out already holds the file', async () => {
    serveSnapshot(holdLock(), oneCopy);
    const outDir = path.join(root, 'elsewhere');
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, 'quilltap.db'), 'older');

    const r = await backup('--out', outDir);

    expect(r.code).toBe(1);
    expect(r.json.error.details.results[0]).toMatchObject({ ok: false, error: 'destination exists' });
    expect(stub.apiCalls(global.fetch)).toEqual([]);
    expect(fs.readFileSync(path.join(outDir, 'quilltap.db'), 'utf8')).toBe('older');
  });

  it('reports a copy the server could not make (exit 1)', async () => {
    serveSnapshot(holdLock(), () => ({ body: { folder: FOLDER, copies: [{ database: 'main', error: 'database or disk is full' }] } }));

    const r = await backup();

    expect(r.code).toBe(1);
    expect(r.json.error.details.results[0]).toMatchObject({ ok: false, error: 'database or disk is full' });
  });

  it('checks the copy, and does not call a damaged one a backup', async () => {
    serveSnapshot(holdLock(), () => {
      const answer = oneCopy();
      writeServerCopy(FOLDER, Buffer.alloc(4096, 7));
      return answer;
    });

    const r = await backup();

    expect(r.code).toBe(1);
    expect(r.json.error.details.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/^verify open failed/) });
  });

  it.each(['../../elsewhere', '/etc', '..', '', 'notes', 42, null])('takes no folder from the answer but a snapshot folder\'s name (%j)', async (folder) => {
    serveSnapshot(holdLock(), () => ({ body: { ...oneCopy().body, folder } }));

    const r = await backup('--out', path.join(root, 'elsewhere'));

    // One object, so that a failure shows the CLI's own message: this case
    // has answered exit 5 on CI twice, and the log did not say why.
    expect({ exit: r.code, code: r.json?.error?.code, message: r.json?.error?.message })
      .toMatchObject({ exit: 1, code: 'SERVER_ERROR' });
    expect(fs.existsSync(path.join(root, 'elsewhere', 'quilltap.db'))).toBe(false);
  });

  it('says so when the answered copy is not in this instance', async () => {
    serveSnapshot(holdLock(), () => ({ body: { folder: FOLDER, copies: [{ database: 'main', file: 'quilltap.db', sizeBytes: 1, durationMs: 1 }] } }));

    const r = await backup();

    expect(r.code).toBe(1);
    expect(r.json.error.details.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/not in this instance's backups folder/) });
  });

  it('a server too old for the action is a failure that says so, never a copy under a lock', async () => {
    serveSnapshot(holdLock(), () => ({ status: 400, body: { error: 'Unknown action: snapshot', availableActions: [] } }));

    const r = await backup();

    expect(r.code).toBe(2);
    expect(r.json.error.message).toMatch(/older than this CLI/);
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(false);
  });

  it('a live lock with no answer is exit 6: another connection can still lock the database, and nothing is copied', async () => {
    holdLock();
    const locked = [];
    global.fetch = jest.fn(async () => {
      live.exec('BEGIN EXCLUSIVE; COMMIT');
      locked.push('no');
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    const copied = jest.spyOn(fs, 'copyFileSync');

    const r = await backup();

    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_UNREACHABLE');
    expect(r.json.error.hint).toMatch(/stop it/);
    expect(locked).toEqual(['no']);
    expect(copied).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(false);
  });

  it('while another quilltap command holds the lock, is refused with exit 5 and names that command', async () => {
    // Held as `db optimize --write` holds it: by the CLI's own claim, in another process.
    holder = spawn(process.execPath, ['-e', `
      require(${JSON.stringify(require.resolve('../../../../packages/quilltap/lib/lock-helpers'))}).acquireWriteLock(${JSON.stringify(dataDir)});
      process.stdout.write('held');
      setInterval(() => {}, 1000);
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    global.fetch = jest.fn();

    const r = await backup();

    expect(r.code).toBe(5);
    expect(r.json.error.code).toBe('LOCKED');
    expect(r.json.error.message).toMatch(new RegExp(`another quilltap command.*process ${holder.pid}`, 'i'));
    expect(r.json.error.message).not.toMatch(/predates|Stop the running Quilltap/);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(false);
  });

  it('a server too old to record its port is still exit 6, and is called that', async () => {
    holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    waitUntilNamed(holder.pid);
    stub.writeServerLock(root, { pid: holder.pid });

    const r = await backup();

    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_NOT_RUNNING');
    expect(r.json.error.message).toMatch(/predates port recording/);
  });

  it('with no server, holds the instance lock while it copies and lets it go after', async () => {
    const lockPath = path.join(dataDir, 'quilltap.lock');
    const real = fs.copyFileSync;
    const during = [];
    jest.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => {
      during.push({ holder: fs.existsSync(lockPath) && JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, to: path.basename(to) });
      return real(from, to, mode);
    });

    const r = await backup();

    expect(r.code).toBe(0);
    // Under another name until it is whole.
    expect(during).toEqual([{ holder: process.pid, to: 'quilltap.db.partial' }]);
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.readdirSync(r.json.data.destDir)).toEqual(['quilltap.db']);
  });

  it('with no server, a copy that fails leaves no file and lets the lock go', async () => {
    jest.spyOn(fs, 'copyFileSync').mockImplementation((_from, to) => {
      fs.writeFileSync(to, 'half');
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    const outDir = path.join(root, 'elsewhere');

    const r = await backup('--out', outDir);

    expect(r.code).toBe(1);
    expect(fs.readdirSync(outDir)).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, 'quilltap.lock'))).toBe(false);
  });
});
