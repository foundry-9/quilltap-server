/**
 * One case per row of the exit-code table (spec 4.17 CLI surface, §5.4;
 * lib/cli/errors.js), each run through the binary twice: in text mode
 * (`Error: …` on stderr, nothing on stdout) and with --json (one error
 * envelope on stdout whose `error.code` names the case).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { buildFixtureInstance, loadDriver, BIN, QUILLTAP_PKG, IDS } = require('../../../helpers/cli-fixture-instance');

const { EXIT_TABLE } = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'errors'));

let fixture;
let cwd;
let deadPort;

/** A port nothing listens on: bound once, then closed. */
function freePort() {
  const net = require('net');
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

beforeAll(async () => {
  deadPort = await freePort();
  fixture = buildFixtureInstance();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-exit-cwd-'));
  // 7: `themes create Sample` refuses when ./sample exists.
  fs.mkdirSync(path.join(cwd, 'sample'));
  // 8: a theme folder whose theme.json is not a theme.
  fs.mkdirSync(path.join(cwd, 'not-a-theme'));
  fs.writeFileSync(path.join(cwd, 'not-a-theme', 'theme.json'), '{}');
});

afterAll(() => {
  fixture.cleanup();
  fs.rmSync(cwd, { recursive: true, force: true });
});

function run(argv, { json = false } = {}) {
  return spawnSync(process.execPath, [BIN, ...argv, ...(json ? ['--json'] : [])], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
  });
}

/** A lock record held by this (live, node) test process: the CLI sees the instance in use. */
function holdLock() {
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(fixture.root, 'data', 'quilltap.lock'), JSON.stringify({
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: now,
    lastHeartbeat: now,
    environment: 'local',
    processTitle: 'node',
    processArgv0: process.argv[0],
    history: [],
  }, null, 2));
}

function releaseLock() {
  fs.rmSync(path.join(fixture.root, 'data', 'quilltap.lock'), { force: true });
}

const d = () => ['-d', fixture.root];

/** [exit, code, argv, before?, after?] — one per row of the table. */
const CASES = [
  [0, null, () => ['chats', 'ls', ...d()]],
  [1, 'SQL_ERROR', () => ['db', 'sql', 'SELEC 1', ...d()]],
  [2, 'UNKNOWN_COMMAND', () => ['docs', 'lss']],
  [3, 'NOT_FOUND', () => ['db', 'messages', '--chat', 'Nobody', ...d()]],
  [4, 'AMBIGUOUS', () => ['db', 'messages', '--chat', 'Coffee', ...d()]],
  [5, 'LOCKED', () => ['db', 'optimize', 'main', '--write', ...d()], holdLock, releaseLock],
  [6, 'SERVER_UNREACHABLE', () => ['docs', 'scan', 'Notes', '-p', String(deadPort), ...d()]],
  [7, 'DEST_EXISTS', () => ['themes', 'create', 'Sample']],
  [8, 'PROBLEMS_FOUND', () => ['themes', 'validate', 'not-a-theme']],
];

describe('the exit-code table', () => {
  it('has the nine rows these cases cover', () => {
    expect(EXIT_TABLE.map((r) => r.exit)).toEqual(CASES.map((c) => c[0]));
  });

  it.each(CASES.map((c) => [c[0], c[1] || 'ok', c]))('exit %i (%s)', (exit, code, [, , argvOf, before, after]) => {
    const row = EXIT_TABLE.find((r) => r.exit === exit);
    if (code !== 'ok') expect(row.codes).toContain(code);
    if (before) before();
    try {
      const text = run(argvOf());
      expect(text.status).toBe(exit);
      if (exit !== 0) {
        // Problems found print their report as the result, then the error.
        if (exit !== 8) expect(text.stdout).toBe('');
        expect(text.stderr).toMatch(/^Error: /m);
      }

      const json = run(argvOf(), { json: true });
      expect(json.status).toBe(exit);
      const env = JSON.parse(json.stdout);
      if (exit === 0) {
        expect(env.ok).toBe(true);
      } else {
        expect(env.ok).toBe(false);
        expect(env.error.code).toBe(code);
        expect(typeof env.error.message).toBe('string');
      }
    } finally {
      if (after) after();
    }
  });

  it('an ambiguous match carries its candidates', () => {
    const env = JSON.parse(run(['db', 'messages', '--chat', 'Coffee', ...d()], { json: true }).stdout);
    expect(env.error.candidates.map((c) => c.id).sort()).toEqual([IDS.chat, IDS.chat2].sort());
  });

  it('problems found carry the report as error.details', () => {
    const env = JSON.parse(run(['themes', 'validate', 'not-a-theme'], { json: true }).stdout);
    expect(env.error.details).toEqual(expect.objectContaining({ valid: false }));
  });

  it('a line that does not parse still answers with an envelope under --json', () => {
    const r = run(['chats', 'ls', '--limt', '3', ...d()], { json: true });
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout)).toEqual(expect.objectContaining({
      ok: false,
      command: null,
      error: expect.objectContaining({ code: 'UNKNOWN_FLAG' }),
    }));
  });
});

/**
 * A Quilltap older than one that has opened the instance does not start on it
 * (lib/startup/version-guard.ts), and the CLI's writes keep the same rule
 * (lib/write-door.js): exit 7, VERSION_TOO_OLD, with nothing changed.
 */
describe('a write to an instance that a newer Quilltap has opened', () => {
  const DB_FILES = ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db'];
  const PEPPER = Buffer.alloc(32, 7).toString('base64');
  const CLI_VERSION = require(path.join(QUILLTAP_PKG, 'package.json')).version;
  const UPDATE = "UPDATE characters SET name = 'Maren'";

  let instance;
  let dataDir;

  beforeEach(() => {
    instance = buildFixtureInstance();
    dataDir = path.join(instance.root, 'data');
  });
  afterEach(() => instance.cleanup());

  /** Run `work` on one database of the instance, read-write. */
  function withDb(file, work) {
    const db = new (loadDriver())(path.join(dataDir, file));
    try {
      return work(db);
    } finally {
      db.close();
    }
  }

  const stamp = (version) => withDb('quilltap.db', (db) => db
    .prepare("INSERT OR REPLACE INTO instance_settings (key, value) VALUES ('highest_app_version', ?)").run(version));
  const names = () => withDb('quilltap.db', (db) => db.prepare('SELECT DISTINCT name FROM characters').pluck().all());
  const bytes = () => DB_FILES.map((f) => fs.readFileSync(path.join(dataDir, f)).toString('base64'));
  const lockIsThere = () => fs.existsSync(path.join(dataDir, 'quilltap.lock'));

  function cli(argv, { json = true, env = {} } = {}) {
    const r = spawnSync(process.execPath, [BIN, ...argv, '-d', instance.root, ...(json ? ['--json'] : [])], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, HOME: instance.root, USERPROFILE: instance.root, APPDATA: instance.root, NO_COLOR: '1', ...env },
    });
    return { ...r, envelope: json ? JSON.parse(r.stdout) : null };
  }

  /** `db repl --write` needs a terminal, so its handler is called in a process of its own, with an empty stdin. */
  function repl() {
    const script = `
      const { repl } = require(${JSON.stringify(path.join(QUILLTAP_PKG, 'lib', 'db-raw.js'))}).handlers;
      repl({ args: [], flags: { write: true } }, { instance: () => ({ dataDir: ${JSON.stringify(dataDir)} }) })
        .then(() => console.log('OPENED'), (err) => console.log(JSON.stringify({ code: err.code, exit: err.exitCode, hint: err.hint })));
    `;
    return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', input: '' }).stdout;
  }

  it.each([
    ['db sql --write', ['db', 'sql', UPDATE, '--write']],
    ['db sql --dry-run', ['db', 'sql', UPDATE, '--dry-run']],
    ['db sql --write on another of its databases', ['db', 'sql', 'DELETE FROM llm_logs', '--database', 'logs', '--write']],
    ['db optimize --write', ['db', 'optimize', '--write']],
    ['maintenance run --write', ['maintenance', 'run', '--write']],
  ])('%s is refused and changes nothing', (_name, argv) => {
    stamp('99.0.0');
    const before = bytes();
    const r = cli(argv);
    expect(r.envelope.error).toEqual(expect.objectContaining({
      code: 'VERSION_TOO_OLD',
      message: expect.stringContaining('99.0.0'),
      hint: expect.stringContaining('npx quilltap@99.0.0'),
      details: { cliVersion: CLI_VERSION, instanceVersion: '99.0.0' },
    }));
    expect(r.status).toBe(7);
    expect(bytes()).toEqual(before);
    expect(lockIsThere()).toBe(false);
  });

  it('db repl --write is refused before it opens anything', () => {
    stamp('99.0.0');
    const before = bytes();
    expect(JSON.parse(repl())).toEqual({ code: 'VERSION_TOO_OLD', exit: 7, hint: expect.stringContaining('npx quilltap@99.0.0') });
    expect(bytes()).toEqual(before);
    expect(lockIsThere()).toBe(false);
  });

  it('the lock is claimed before the version is read, so no newer server can start between the check and the write', () => {
    stamp('99.0.0');
    // A lock file that is damaged and not new cannot be claimed: that is the lock's own answer.
    const lockPath = path.join(dataDir, 'quilltap.lock');
    fs.writeFileSync(lockPath, 'not a lock');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(lockPath, old, old);
    const r = cli(['db', 'optimize', '--write']);
    expect([r.status, r.envelope.error.code]).toEqual([1, 'ERROR']);
  });

  it('the hint allows for a development version, which may not be on npm', () => {
    stamp('99.0.0-dev.3');
    expect(cli(['db', 'sql', UPDATE, '--write']).envelope.error.hint).toContain('may not be on npm');
    stamp('99.0.0');
    expect(cli(['db', 'sql', UPDATE, '--write']).envelope.error.hint).not.toContain('may not be on npm');
  });

  it('a stamp with spaces around it counts as the version it is', () => {
    stamp(' 99.0.0\n');
    const { error } = cli(['db', 'sql', UPDATE, '--write']).envelope;
    expect(error).toEqual(expect.objectContaining({ code: 'VERSION_TOO_OLD', details: { cliVersion: CLI_VERSION, instanceVersion: '99.0.0' } }));
    expect(error.hint).toContain('"npx quilltap@99.0.0"');
  });

  it('a read works', () => {
    stamp('99.0.0');
    expect(cli(['db', 'sql', 'SELECT count(*) AS n FROM characters']).envelope.data).toEqual([{ n: 2 }]);
  });

  it('a backup made with no server running works', () => {
    stamp('99.0.0');
    const r = cli(['db', 'backup']);
    expect(r.status).toBe(0);
    expect(r.envelope.data.summary).toEqual(expect.objectContaining({ ok: 3, total: 3 }));
    expect(lockIsThere()).toBe(false);
  });

  it('instances restore-key works', () => {
    stamp('99.0.0');
    const r = cli(['instances', 'restore-key', '--no-passphrase', '--write'], { env: { ENCRYPTION_MASTER_PEPPER: PEPPER } });
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'quilltap.dbkey'))).toBe(true);
    expect(lockIsThere()).toBe(false);
  });

  it.each([
    ['no stamp', () => {}],
    ['no settings table', () => withDb('quilltap.db', (db) => db.exec('DROP TABLE instance_settings'))],
    ['a stamp that is no version', () => stamp('the day before yesterday')],
    ['an older stamp', () => stamp('4.17.0')],
    ["this CLI's own version", () => stamp(CLI_VERSION)],
  ])('%s is allowed', (_name, prepare) => {
    prepare();
    expect(cli(['db', 'sql', UPDATE, '--write']).status).toBe(0);
    expect(names()).toEqual(['Maren']);
    expect(repl()).toContain('OPENED');
  });

  it('an instance without a main database is allowed', () => {
    fs.rmSync(path.join(dataDir, 'quilltap.db'));
    expect(cli(['db', 'sql', 'DELETE FROM llm_logs', '--database', 'logs', '--write']).envelope.data).toEqual(expect.objectContaining({ changes: 1 }));
  });

  it('a main database that is there and cannot be read is an error, not "no version"', () => {
    fs.writeFileSync(path.join(dataDir, 'quilltap.db'), Buffer.alloc(4096, 0x61));
    const before = bytes();
    for (const argv of [['db', 'sql', 'DELETE FROM llm_logs', '--database', 'logs', '--write'], ['db', 'optimize', '--write']]) {
      const r = cli(argv);
      expect([r.status, r.envelope.error.code]).toEqual([1, 'DB_OPEN_FAILED']);
      expect(bytes()).toEqual(before);
      expect(lockIsThere()).toBe(false);
    }
  });

  /** A process that is killed inside a transaction big enough to have reached the file. */
  function killInsideTransaction() {
    const helper = require.resolve('../../../helpers/cli-fixture-instance');
    const r = spawnSync(process.execPath, ['-e', `
      const db = new (require(${JSON.stringify(helper)}).loadDriver())(${JSON.stringify(path.join(dataDir, 'quilltap.db'))});
      db.pragma('cache_size = 5');
      db.exec("CREATE TABLE IF NOT EXISTS filler (bytes BLOB)");
      db.exec("BEGIN IMMEDIATE; UPDATE characters SET name = 'never saved'");
      const add = db.prepare('INSERT INTO filler VALUES (randomblob(4000))');
      for (let i = 0; i < 300; i++) add.run();
      process.kill(process.pid, 'SIGKILL');
    `]);
    expect(r.signal).toBe('SIGKILL');
    expect(fs.statSync(path.join(dataDir, 'quilltap.db-journal')).size).toBeGreaterThan(0);
  }

  it('after a crash the version is still read: the half-written transaction is rolled back first', () => {
    killInsideTransaction();
    expect(cli(['db', 'optimize', '--write']).status).toBe(0);
    expect(names().sort()).toEqual(['Lorian', 'Riya']);

    stamp('99.0.0');
    killInsideTransaction();
    expect(cli(['db', 'optimize', '--write']).envelope.error.code).toBe('VERSION_TOO_OLD');
    expect(names().sort()).toEqual(['Lorian', 'Riya']);
  });
});
