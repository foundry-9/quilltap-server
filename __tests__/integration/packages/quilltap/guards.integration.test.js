/**
 * The --write guard on the real commands (spec 4.17 CLI surface, §5.5),
 * driven through the binary on a fixture instance with the real SQLite
 * driver, and a stub server for the commands that call one.
 *
 * Each guarded command, without --write and off a terminal, prints its
 * preview, changes nothing and exits 2 (WRITE_REQUIRED, the preview in
 * error.details under --json); with --dry-run it exits 0 and changes nothing;
 * with --write it does what it says. "Changes nothing" is checked where the
 * change would land: the database rows, the database files, the lock file,
 * the key file, and the requests the stub server received. `db sql` is
 * checked under --read-only too: a statement that reads runs, one that writes
 * is refused.
 *
 * The table-driven check over every command's class is lib/__tests__/
 * guards.test.js; this file is about what the commands themselves do.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { buildFixtureInstance, loadDriver, BIN, IDS } = require('../../../helpers/cli-fixture-instance');

let fixture;
let server;
let port;
const requests = [];

/** Run the binary without blocking this process (the stub server lives here). */
function run(argv, { env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...argv], {
      env: { ...process.env, NO_COLOR: '1', HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, ...env },
      // Off a terminal, and with no pipe to close: the CLI asks nothing and
      // never reads its stdin, so on a busy machine it had exited before the
      // end of an empty input was written, which failed the test with EPIPE.
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (status) => {
      let json = null;
      try { json = JSON.parse(stdout); } catch { json = null; }
      resolve({ status, stdout, stderr, json });
    });
  });
}

const d = () => ['-d', fixture.root];
const p = () => ['-p', String(port)];
const dataFile = (name) => path.join(fixture.root, 'data', name);

function query(sql, ...params) {
  const Database = loadDriver();
  const db = new Database(dataFile('quilltap.db'));
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function fileState(name) {
  const st = fs.statSync(dataFile(name));
  return { size: st.size, mtimeMs: st.mtimeMs, sha: crypto.createHash('sha256').update(fs.readFileSync(dataFile(name))).digest('hex') };
}

/** The stub server: records every request and answers what each command expects. */
function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let parsed = null;
        try { parsed = body ? JSON.parse(body) : null; } catch { parsed = body; }
        // The CLI's identity check (its server client). This stub answers as a
        // server older than the status endpoint, so the call goes on with an
        // IDENTITY_UNCHECKED warning; the fixture instance holds no lock to
        // compare. It is not one of the requests a guard counts.
        if (req.url === '/api/v1/system/status') {
          res.statusCode = 404;
          res.end('{"error":"Not found"}');
          return;
        }
        requests.push({ method: req.method, url: req.url, body: parsed });
        res.setHeader('Content-Type', 'application/json');
        if (req.url.includes('action=repair')) {
          const dryRun = Boolean(parsed && parsed.dryRun);
          res.end(JSON.stringify({ report: {
            dryRun,
            found: { related: { links: 1, rows: 1 }, consolidatedFrom: { links: 0, digests: 0 }, supersededBy: 0, missingEmbeddings: 0 },
            ...(dryRun ? {} : { repaired: { relatedRowsTouched: 1, digestsTouched: 0, membersCut: 0, charactersAffected: 1, embeddingJobsQueued: 0 } }),
          } }));
          return;
        }
        if (req.url.startsWith('/api/v1/memories/')) {
          res.end(JSON.stringify({ memory: { keystone: true } }));
          return;
        }
        if (req.url.includes('action=delete-file')) {
          if (parsed && parsed.path === 'used.md' && !parsed.dissociate) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'File is linked to other items', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: {
              characters: [{ id: 'c-1', name: 'Ottoline', usage: 'default' }],
              messages: [
                { chatId: 'chat-1', chatName: 'Tea at the Orangery', messageId: 'm-1' },
                { chatId: 'chat-1', chatName: 'Tea at the Orangery', messageId: 'm-2' },
              ],
            } } }));
            return;
          }
          res.end(JSON.stringify({ data: { deleted: true, path: parsed && parsed.path } }));
          return;
        }
        res.end(JSON.stringify({ data: {}, pruneComplete: true, archiveFileId: 'f-1' }));
      });
    });
    server.listen(0, () => {
      port = server.address().port;
      resolve();
    });
  });
}

beforeAll(async () => {
  await startServer();
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  fixture = buildFixtureInstance();
  requests.length = 0;
  // An old finished job, which `maintenance run` would reap.
  const Database = loadDriver();
  const db = new Database(dataFile('quilltap.db'));
  db.prepare("INSERT INTO background_jobs (id, userId, type, status, scheduledAt, completedAt, createdAt, updatedAt) VALUES ('old-job', 'u1', 'MEMORY_EXTRACTION', 'COMPLETED', ?, ?, ?, ?)")
    .run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z');
  db.close();
});

afterEach(() => fixture.cleanup());

/** A stale lock left by a process that is gone. */
function writeStaleLock() {
  fs.writeFileSync(dataFile('quilltap.lock'), JSON.stringify({
    pid: 2147480000, hostname: os.hostname(), environment: 'local', processTitle: 'quilltap-web',
    startedAt: '2026-01-01T00:00:00.000Z', lastHeartbeat: '2026-01-01T00:00:00.000Z', history: [],
  }));
}

const DELETE_RIYA = "DELETE FROM characters WHERE name = 'Riya'";
const riya = () => query("SELECT id FROM characters WHERE name = 'Riya'").length;

/**
 * [label, argv, before(), unchanged() → a value that must not change,
 *  server: the requests allowed without --write].
 */
const GUARDED = [
  ['db sql (a statement that changes rows)', () => ['db', 'sql', DELETE_RIYA, ...d()], null, () => riya(), 'none'],
  ['db optimize', () => ['db', 'optimize', 'main', ...d()], null, () => fileState('quilltap.db').sha, 'none'],
  ['maintenance run', () => ['maintenance', 'run', ...d()], null, () => query("SELECT id FROM background_jobs WHERE id = 'old-job'").length, 'none'],
  ['lock override', () => ['lock', 'override', ...d()], writeStaleLock, () => fs.existsSync(dataFile('quilltap.lock')), 'none'],
  ['instances restore-key', () => ['instances', 'restore-key', ...d()], null, () => fs.existsSync(dataFile('quilltap.dbkey')), 'none'],
  ['characters archive', () => ['characters', 'archive', 'Lorian', ...d(), ...p()], null, () => requests.length, 'none'],
  ['characters rehydrate', () => ['characters', 'rehydrate', 'Lorian', ...d(), ...p()], null, () => requests.length, 'none'],
  ['memories keystone', () => ['memories', 'keystone', IDS.memory.slice(0, 8), ...d(), ...p()], null, () => requests.length, 'none'],
  ['memories validate --repair', () => ['memories', 'validate', '--repair', ...d(), ...p()], null,
    () => requests.filter((r) => !(r.body && r.body.dryRun === true)).length, 'rehearsal'],
  ['stores delete', () => ['stores', 'delete', 'Notes', 'today.md', ...d(), ...p()], null, () => requests.length, 'none'],
  ['stores rmdir', () => ['stores', 'rmdir', 'Notes', 'drafts', ...d(), ...p()], null, () => requests.length, 'none'],
  ['stores write --force', () => ['stores', 'write', 'Notes', 'today.md', path.join(fixture.root, 'logs', 'combined.log'), '--force', ...d(), ...p()],
    null, () => requests.length, 'none'],
  ['stores copy --force', () => ['stores', 'copy', 'Notes', 'today.md', 'Notes', 'copy.md', '--force', ...d(), ...p()], null, () => requests.length, 'none'],
];

const PEPPER = { ENCRYPTION_MASTER_PEPPER: crypto.randomBytes(32).toString('base64') };

describe('without --write, off a terminal: the preview, nothing changed, exit 2', () => {
  it.each(GUARDED)('%s', async (_label, argvOf, before, unchanged, allowed) => {
    if (before) before();
    const was = unchanged();
    const text = await run(argvOf(), { env: PEPPER });
    expect({ status: text.status, stderr: text.stderr }).toEqual({
      status: 2,
      stderr: expect.stringMatching(/^Error: Nothing was changed; add --write to apply, or --dry-run to preview\./m),
    });
    expect(text.stdout.trim().length).toBeGreaterThan(0); // the preview, in words
    expect(unchanged()).toEqual(was);

    const json = await run([...argvOf(), '--json'], { env: PEPPER });
    expect(json.status).toBe(2);
    expect(json.json.error.code).toBe('WRITE_REQUIRED');
    expect(json.json.error.details).toBeTruthy();
    expect(unchanged()).toEqual(was);
    if (allowed === 'none') expect(requests.filter((r) => r.method !== 'GET')).toEqual([]);
    // No guarded command leaves a lock behind.
    if (_label !== 'lock override') expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });
});

describe('with --dry-run: the preview is the result, exit 0, nothing changed', () => {
  it.each(GUARDED)('%s', async (_label, argvOf, before, unchanged, allowed) => {
    if (before) before();
    const was = unchanged();
    const r = await run([...argvOf(), '--dry-run', '--json'], { env: PEPPER });
    expect({ status: r.status, error: r.json && r.json.error }).toEqual({ status: 0, error: undefined });
    expect(r.json.data.dryRun).toBe(true);
    expect(unchanged()).toEqual(was);
    if (allowed === 'none') expect(requests.filter((q) => q.method !== 'GET')).toEqual([]);
  });
});

describe('what the previews say', () => {
  it('db sql rolls its statement back and reports the rows it would change', async () => {
    const r = await run(['db', 'sql', DELETE_RIYA, '--dry-run', '--json', ...d()]);
    expect(r.json.data).toEqual({
      statement: DELETE_RIYA, database: 'main', previewed: true, changes: 1, reason: null, dryRun: true,
      // Nothing hangs on this character, so nothing else would change.
      otherRows: {}, otherRowsMayChangeIn: [],
    });
    expect(riya()).toBe(1);
  });

  it('db sql does not preview a statement that cannot run in a transaction, and runs nothing', async () => {
    const before = fileState('quilltap.db').sha;
    const r = await run(['db', 'sql', 'VACUUM', '--dry-run', '--json', ...d()]);
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({ previewed: false, changes: null }));
    expect(fileState('quilltap.db').sha).toBe(before);
  });

  it('db sql does not run ATTACH in a preview (it would create a file)', async () => {
    const target = path.join(fixture.root, 'attached.db');
    const r = await run(['db', 'sql', `ATTACH '${target}' AS a`, '--dry-run', '--json', ...d()]);
    expect(r.status).toBe(0);
    expect(r.json.data.previewed).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });

  it.each([
    ['a block comment', (t) => `/* c */ ATTACH '${t}' AS a`],
    ['a line comment', (t) => `-- c\nATTACH '${t}' AS a`],
    ['several comments and spaces', (t) => `  /* a */ -- b\n /* c */\n attach database '${t}' as a`],
    ['VACUUM INTO', (t) => `VACUUM INTO '${t}'`],
    ['VACUUM INTO after a comment', (t) => `/* c */ VACUUM main INTO '${t}'`],
  ])('db sql never runs %s in a preview, without --write or with --dry-run', async (_label, statement) => {
    for (const extra of [[], ['--dry-run']]) {
      const target = path.join(fixture.root, `escape-${extra.length}.db`);
      // `--` ends the flags, so a statement may start with a `--` comment.
      const r = await run(['db', 'sql', ...extra, '--json', ...d(), '--', statement(target)]);
      expect(r.status).toBe(extra.length ? 0 : 2);
      const data = extra.length ? r.json.data : r.json.error.details;
      expect(data.previewed).toBe(false);
      expect(fs.existsSync(target)).toBe(false);
    }
  });

  it('stores delete looks the file up in the store, offline', async () => {
    const r = await run(['stores', 'delete', 'Notes', 'today.md', '--dry-run', '--json', ...d(), ...p()]);
    expect(r.json.data.target).toEqual(expect.objectContaining({ store: 'Notes', path: 'today.md', kind: 'file', sizeBytes: 40 }));
  });

  it('characters archive finds the character and asks no server', async () => {
    const r = await run(['characters', 'archive', 'Lorian', '--dry-run', '--json', ...d(), ...p()]);
    expect(r.json.data).toEqual({ action: 'archive', character: { id: IDS.lorian, name: 'Lorian', archivedAt: null }, dryRun: true });
    expect(requests).toEqual([]);
  });

  it('memories validate --repair asks the server only for a rehearsal', async () => {
    await run(['memories', 'validate', '--repair', '--json', ...d(), ...p()]);
    expect(requests.map((r) => r.body && r.body.dryRun)).toEqual([true]);
  });
});

describe('with --write (or -y, --yes) the change is made', () => {
  it('db sql --write deletes the row and releases the lock', async () => {
    const r = await run(['db', 'sql', DELETE_RIYA, '--write', '--json', ...d()]);
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual({ changes: 1, lastInsertRowid: expect.any(Number), otherRowsChanged: false });
    expect(riya()).toBe(0);
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });

  it('maintenance run -y reaps the old job', async () => {
    const r = await run(['maintenance', 'run', '-y', '--json', ...d()]);
    expect(r.status).toBe(0);
    expect(query("SELECT id FROM background_jobs WHERE id = 'old-job'")).toEqual([]);
  });

  it('lock override --yes removes the stale lock', async () => {
    writeStaleLock();
    const r = await run(['lock', 'override', '--yes', ...d()]);
    expect(r.status).toBe(0);
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });

  it('the old spelling db --lock-override is a usage error and leaves the lock (gone since 4.20.0)', async () => {
    writeStaleLock();
    const r = await run(['db', '--lock-override', ...d()]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Unknown flag --lock-override');
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(true);
  });

  it('stores delete --write asks the server to delete the file', async () => {
    const r = await run(['stores', 'delete', 'Notes', 'today.md', '--write', '--json', ...d(), ...p()]);
    expect(r.status).toBe(0);
    expect(requests.map((q) => q.body)).toEqual([{ path: 'today.md' }]);
  });

  it('stores delete names what uses a file the server refuses to delete, and exits 7 (#1030)', async () => {
    const text = await run(['stores', 'delete', 'Notes', 'used.md', '--write', ...d(), ...p()]);
    expect(text.status).toBe(7);
    expect(text.stderr).toContain('Ottoline (portrait)');
    expect(text.stderr).toContain('Tea at the Orangery (2 messages)');
    expect(text.stderr).toContain('--dissociate --write');
    const json = await run(['stores', 'delete', 'Notes', 'used.md', '--write', '--json', ...d(), ...p()]);
    expect(json.json.error).toMatchObject({
      code: 'CONFLICT',
      details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [{ name: 'Ottoline' }] } },
    });
  });

  it('stores delete --dissociate asks the server to clear the uses and delete the file (#1030)', async () => {
    const r = await run(['stores', 'delete', 'Notes', 'used.md', '--dissociate', '--write', '--json', ...d(), ...p()]);
    expect(r.status).toBe(0);
    expect(requests.map((q) => q.body)).toEqual([{ path: 'used.md', dissociate: true }]);
  });

  it('characters archive --write asks the server to archive', async () => {
    const r = await run(['characters', 'archive', 'Lorian', '--write', '--json', ...d(), ...p()]);
    expect(r.status).toBe(0);
    expect(requests.map((q) => q.url)).toEqual([`/api/v1/characters/${IDS.lorian}?action=archive`]);
  });

  it('memories validate --repair --write rehearses nothing and repairs', async () => {
    const r = await run(['memories', 'validate', '--repair', '--write', '--json', ...d(), ...p()]);
    expect(r.status).toBe(0);
    expect(requests.map((q) => q.body && q.body.dryRun)).toEqual([false]);
  });
});

describe('--read-only and db sql', () => {
  it('runs a statement that reads', async () => {
    const r = await run(['db', 'sql', 'SELECT count(*) AS n FROM characters', '--read-only', '--json', ...d()]);
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual([{ n: 2 }]);
  });

  it.each([['--read-only'], ['QUILLTAP_READONLY']])('refuses one that writes (%s), even with --write', async (how) => {
    const argv = ['db', 'sql', DELETE_RIYA, '--write', '--json', ...d(), ...(how === '--read-only' ? ['--read-only'] : [])];
    const r = await run(argv, { env: how === 'QUILLTAP_READONLY' ? { QUILLTAP_READONLY: '1' } : {} });
    expect(r.status).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(riya()).toBe(1);
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });

  it('refuses a file-writing command (db backup) and writes no file', async () => {
    const out = path.join(fixture.root, 'snap');
    const r = await run(['db', 'backup', '--out', out, '--read-only', '--json', ...d()]);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(fs.existsSync(out)).toBe(false);
  });
});

describe('instances add off a terminal records no passphrase only when told to', () => {
  let home;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-add-')); });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const homeEnv = () => ({ HOME: home, USERPROFILE: home, APPDATA: home });
  const registered = async () => (await run(['instances', 'list', '--json'], { env: homeEnv() })).json.data;

  it('without --passphrase or --no-passphrase: INPUT_REQUIRED (2), naming both, and nothing registered', async () => {
    const r = await run(['instances', 'add', 'Sandbox', fixture.root, '--json'], { env: homeEnv() });
    expect(r.status).toBe(2);
    expect(r.json.error.code).toBe('INPUT_REQUIRED');
    expect(r.json.error.hint).toMatch(/--passphrase-file <path>.*--no-passphrase/);
    expect(JSON.stringify(await registered())).not.toMatch(/Sandbox/);
  });

  it('with --no-passphrase: registered, no passphrase', async () => {
    const r = await run(['instances', 'add', 'Sandbox', fixture.root, '--no-passphrase', '--json'], { env: homeEnv() });
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({ name: 'Sandbox', passphraseRecorded: false }));
  });

  it('with --passphrase: registered with it', async () => {
    const r = await run(['instances', 'add', 'Sandbox', fixture.root, '--passphrase', 'brass-lantern', '--json'], { env: homeEnv() });
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({ name: 'Sandbox', passphraseRecorded: true }));
  });

  it('with --passphrase-file: registered with the file\'s passphrase, and no command-line warning', async () => {
    const file = path.join(home, 'passphrase.txt');
    fs.writeFileSync(file, 'brass-lantern\n');
    const r = await run(['instances', 'add', 'Sandbox', fixture.root, '--passphrase-file', file, '--json'], { env: homeEnv() });
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({ name: 'Sandbox', passphraseRecorded: true }));
    expect(r.json.warnings.map((w) => w.code)).not.toContain('PASSPHRASE_ON_COMMAND_LINE');
  });

  it('with both: FLAG_CONFLICT (2)', async () => {
    const r = await run(['instances', 'add', 'Sandbox', fixture.root, '--passphrase', 'x', '--no-passphrase', '--json'], { env: homeEnv() });
    expect(r.status).toBe(2);
    expect(r.json.error.code).toBe('FLAG_CONFLICT');
  });
});
