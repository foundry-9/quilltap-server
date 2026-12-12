/**
 * `quilltap status` and `quilltap doctor` (spec 4.17 CLI surface, §5.8):
 * status reports the instance, its lock and the server found for it, and exits
 * 0 whatever it finds; doctor's checks each say ok, warn, fail or skip, and
 * any failed check is PROBLEMS_FOUND (exit 8) with the report as the error's
 * details.
 *
 * The server is this process's `fetch` stand-in (helpers/server-stub.js); the
 * databases are the real ones in output-schemas.integration.test.js, and here
 * the doors that open them are stood in for where a check needs them.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { runLine, contextFor } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse, statusBody } = require('./helpers/server-stub');
const { validate } = require('./helpers/schema-validate');
const { loadSchemas } = require('../cli/catalogue/schemas');
const { checks } = require('../status-commands');
const dbHelpers = require('../db-helpers');
const dbkey = require('../dbkey');
const nativeModules = require('../native-modules');

let root;
let savedFetch;
let liveServer;

beforeAll(() => {
  liveServer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
});
afterAll(() => liveServer.kill());

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-status-'));
  fs.mkdirSync(path.join(root, 'data'));
  savedFetch = global.fetch;
  global.fetch = jest.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
});

afterEach(() => {
  global.fetch = savedFetch;
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const D = () => ['--data-dir', root];
const schema = (name) => loadSchemas()[name];

/** The resolved instance, as the dispatcher would hand it. */
function resolved() {
  return { root, dataDir: path.join(root, 'data'), instanceName: null, source: 'data-dir-flag', passphrase: '' };
}

// ---------- status ----------

describe('status', () => {
  it('no lock and no server: exit 0, server null', async () => {
    const r = await runLine(['status', ...D(), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({
      instance: { name: null, dataDir: root, source: 'data-dir-flag' },
      lock: { state: 'absent', pid: null, port: null },
      server: null,
      cli: { version: expect.any(String) },
    });
    expect(validate(schema('InstanceStatus'), r.json.data)).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('a stale lock: its facts, and no server', async () => {
    writeServerLock(root, { pid: 2 ** 22 + 4321, port: 3005 });
    const r = await runLine(['status', ...D(), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.lock).toMatchObject({ state: 'stale', pid: 2 ** 22 + 4321, port: 3005, heartbeatAgeSeconds: expect.any(Number) });
    expect(r.json.data.server).toBeNull();
  });

  it('a live lock with a server that holds it: confirmed, with its version and uptime', async () => {
    const held = writeServerLock(root, { pid: liveServer.pid, port: 3005 });
    global.fetch = fetchWithStatus(held, async () => jsonResponse(404, {}));
    const r = await runLine(['status', ...D(), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.lock).toMatchObject({ state: 'active', pid: liveServer.pid, port: 3005 });
    expect(r.json.data.server).toEqual({
      url: 'http://localhost:3005', source: 'lock', reachable: true, identity: 'confirmed',
      version: '4.17.0', uptimeSeconds: 5, ready: true, locked: false, problem: null,
    });
    expect(validate(schema('InstanceStatus'), r.json.data)).toEqual([]);
  });

  it.each([
    ['another instance\'s server', () => fetchWithStatus({ pid: 1, startedAt: 'then' }, null), 'wrong-instance', 'WRONG_INSTANCE'],
    ['a locked server', () => jest.fn(async () => jsonResponse(200, statusBody(null, { locked: true }))), 'locked', 'SERVER_LOCKED'],
    ['no answer', () => global.fetch, null, 'SERVER_UNREACHABLE'],
  ])('%s still exits 0, and says so', async (_label, fetchFor, identity, code) => {
    writeServerLock(root);
    global.fetch = fetchFor();
    const r = await runLine(['status', ...D(), '--port', '3999', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.server).toMatchObject({ url: 'http://localhost:3999', source: 'port', identity, problem: { code } });
    expect(validate(schema('InstanceStatus'), r.json.data)).toEqual([]);
  });

  it('prints the instance, the lock, the server and the CLI in text mode', async () => {
    const r = await runLine(['status', ...D()]);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n').map((l) => l.split(/\s+/)[0])).toEqual(['Instance', 'Lock', 'Server', 'CLI', '']);
    expect(r.stdout).toContain('Server    not running');
  });
});

// ---------- doctor, check by check ----------

describe('doctor checks', () => {
  it('node: ok at or above the engines floor, fail below it', () => {
    expect(checks.nodeCheck('24.1.0').status).toBe('ok');
    expect(checks.nodeCheck('22.11.0')).toMatchObject({ status: 'fail', hint: expect.stringContaining('Install Node 24') });
  });

  it('instance: ok when it resolves and its data directory exists; fail otherwise', () => {
    const state = {};
    expect(checks.instanceCheck(contextFor(['doctor', ...D()]), state)).toMatchObject({ id: 'instance', status: 'ok' });
    expect(state.resolved.root).toBe(root);
    const missing = path.join(root, 'nowhere');
    expect(checks.instanceCheck(contextFor(['doctor', '--data-dir', missing]), {}))
      .toMatchObject({ status: 'fail', message: expect.stringContaining('has no data directory') });
    expect(checks.instanceCheck({ instance: () => { throw new Error('Unknown instance "Nobody"'); } }, {}))
      .toMatchObject({ status: 'fail', message: 'Unknown instance "Nobody"' });
  });

  it('native-driver: ok when the driver loads, fail with its hint when not', () => {
    jest.spyOn(nativeModules, 'checkDatabaseNativeModule').mockReturnValueOnce({ ok: true, path: '/x' })
      .mockReturnValueOnce({ ok: false, message: 'the prebuilt driver is missing', hint: 'Reinstall quilltap.' });
    expect(checks.nativeDriverCheck({}).status).toBe('ok');
    expect(checks.nativeDriverCheck({})).toMatchObject({ status: 'fail', hint: 'Reinstall quilltap.' });
  });

  describe('key', () => {
    it('ok with no key file and no databases (a new instance)', async () => {
      expect((await checks.keyCheck({ resolved: resolved() })).status).toBe('ok');
    });

    it('warn with no key file beside existing databases', async () => {
      fs.writeFileSync(path.join(root, 'data', 'quilltap.db'), '');
      expect((await checks.keyCheck({ resolved: resolved() })).status).toBe('warn');
    });

    it('ok when the key file opens; skip when it needs a passphrase none gave; fail when it will not open', async () => {
      jest.spyOn(dbkey, 'readDbKeyFile').mockReturnValue({ version: 2 });
      const load = jest.spyOn(dbHelpers, 'loadDbKey');
      load.mockResolvedValueOnce('pepper');
      const state = { resolved: resolved() };
      expect((await checks.keyCheck(state)).status).toBe('ok');
      expect(state.pepper).toBe('pepper');
      const { CliError } = require('../cli/errors');
      load.mockRejectedValueOnce(new CliError('INPUT_REQUIRED', 'No passphrase provided'));
      expect(await checks.keyCheck({ resolved: resolved() })).toMatchObject({ status: 'skip', hint: expect.stringContaining('--passphrase') });
      load.mockRejectedValueOnce(new Error('wrong passphrase'));
      expect(await checks.keyCheck({ resolved: resolved() })).toMatchObject({ status: 'fail', message: expect.stringContaining('wrong passphrase') });
    });

    it('fail when the key file cannot be read', async () => {
      jest.spyOn(dbkey, 'readDbKeyFile').mockImplementation(() => { throw new Error('Unexpected token'); });
      expect(await checks.keyCheck({ resolved: resolved() })).toMatchObject({ status: 'fail', message: expect.stringContaining('cannot be read') });
    });
  });

  describe('databases', () => {
    const fakeDb = (n = 3) => ({ prepare: () => ({ get: () => ({ n, value: '4.16.0' }) }), close: () => {} });
    const touchAll = () => {
      for (const f of ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db']) fs.writeFileSync(path.join(root, 'data', f), '');
    };

    it('skip without the instance, its key or the driver', () => {
      expect(checks.databasesCheck({ resolved: resolved(), keyOk: false, driverOk: true }).status).toBe('skip');
    });

    it('warn when there are none yet', () => {
      expect(checks.databasesCheck({ resolved: resolved(), keyOk: true, driverOk: true }).status).toBe('warn');
    });

    it('ok when all three open and answer; fail when one will not, or is missing', () => {
      touchAll();
      jest.spyOn(dbHelpers, 'openMainDb').mockImplementation(() => fakeDb());
      jest.spyOn(dbHelpers, 'openLlmLogsDb').mockImplementation(() => fakeDb());
      jest.spyOn(dbHelpers, 'openMountIndexDb').mockImplementation(() => fakeDb());
      const state = { resolved: resolved(), keyOk: true, driverOk: true };
      expect(checks.databasesCheck(state)).toMatchObject({ status: 'ok', message: expect.stringContaining('All three open') });
      expect(state.highestAppVersion).toBe('4.16.0');
      dbHelpers.openLlmLogsDb.mockImplementation(() => { throw new Error('Cannot open LLM logs database: file is not a database'); });
      expect(checks.databasesCheck({ resolved: resolved(), keyOk: true, driverOk: true }))
        .toMatchObject({ status: 'fail', message: expect.stringContaining('quilltap-llm-logs.db: Cannot open'), hint: expect.stringContaining('db integrity') });
      fs.rmSync(path.join(root, 'data', 'quilltap-mount-index.db'));
      expect(checks.databasesCheck({ resolved: resolved(), keyOk: true, driverOk: true }).message).toContain('quilltap-mount-index.db is missing');
    });
  });

  describe('lock', () => {
    it.each([
      ['absent', () => {}, 'ok'],
      ['active', () => writeServerLock(root, { pid: liveServer.pid }), 'ok'],
      ['stale', () => writeServerLock(root, { pid: 2 ** 22 + 4321 }), 'warn'],
      ['corrupt', () => fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), '{ nope'), 'fail'],
    ])('%s is %s', (_state, arrange, status) => {
      arrange();
      expect(checks.lockCheck({ resolved: resolved() }).status).toBe(status);
    });

    it('a stale lock\'s hint names lock clean', () => {
      writeServerLock(root, { pid: 2 ** 22 + 4321 });
      expect(checks.lockCheck({ resolved: resolved() }).hint).toContain('quilltap lock clean');
    });
  });

  describe('server', () => {
    const ctx = (extra = []) => contextFor(['doctor', ...D(), ...extra]);
    const lockOf = () => require('../lock-helpers').getLockStatus(path.join(root, 'data'));

    it('skip when no server runs', async () => {
      expect((await checks.serverCheck(ctx(), { resolved: resolved(), lock: lockOf() })).status).toBe('skip');
    });

    it('fail when a live lock records no port', async () => {
      writeServerLock(root, { pid: liveServer.pid });
      expect(await checks.serverCheck(ctx(), { resolved: resolved(), lock: lockOf() }))
        .toMatchObject({ status: 'fail', message: expect.stringContaining('records no port') });
    });

    it('ok when the lock\'s server answers and holds the instance', async () => {
      const held = writeServerLock(root, { pid: liveServer.pid, port: 3005 });
      global.fetch = fetchWithStatus(held, null);
      const state = { resolved: resolved(), lock: lockOf() };
      expect(await checks.serverCheck(ctx(), state)).toMatchObject({ status: 'ok', message: expect.stringContaining('holds this instance') });
      expect(state.server.version).toBe('4.17.0');
    });

    it('fail when it does not answer, or another instance\'s server does', async () => {
      writeServerLock(root, { pid: liveServer.pid, port: 3005 });
      expect((await checks.serverCheck(ctx(), { resolved: resolved(), lock: lockOf() })).status).toBe('fail');
      global.fetch = fetchWithStatus({ pid: 1, startedAt: 'then' }, null);
      expect(await checks.serverCheck(ctx(), { resolved: resolved(), lock: lockOf() }))
        .toMatchObject({ status: 'fail', message: expect.stringContaining('is not the one holding') });
    });

    it('warn when its identity cannot be checked (an older server)', async () => {
      writeServerLock(root, { pid: liveServer.pid, port: 3005 });
      global.fetch = jest.fn(async () => jsonResponse(404, {}));
      expect((await checks.serverCheck(ctx(), { resolved: resolved(), lock: lockOf() })).status).toBe('warn');
    });
  });

  it('versions: warn when the instance has seen a newer Quilltap, or the server differs; ok otherwise', () => {
    const mine = require('../cli/help').version();
    expect(checks.versionsCheck({ highestAppVersion: '99.0.0' })).toMatchObject({ status: 'warn', message: expect.stringContaining('newer than this CLI') });
    expect(checks.versionsCheck({ highestAppVersion: '4.0.0' }).status).toBe('ok');
    expect(checks.versionsCheck({ highestAppVersion: null }).status).toBe('ok');
    expect(checks.versionsCheck({ highestAppVersion: '4.0.0', server: { version: '0.0.1' } }))
      .toMatchObject({ status: 'warn', message: expect.stringContaining('running server is Quilltap 0.0.1') });
    expect(checks.versionsCheck({ highestAppVersion: '4.0.0', server: { version: mine } }).status).toBe('ok');
  });

  it('migrations: skip without the database, ok with none unrecorded, info (not warn) with some', () => {
    expect(checks.migrationsCheck({}).status).toBe('skip');
    expect(checks.migrationsCheck({ pendingMigrations: [] }).status).toBe('ok');
    // The server never records a migration that was checked and had nothing
    // to do, so an unrecorded one is not necessarily waiting to run (#583).
    expect(checks.migrationsCheck({ pendingMigrations: [{ id: 'a' }, { id: 'b' }] }))
      .toMatchObject({
        status: 'info',
        message: '2 migrations are not recorded as applied.',
        hint: expect.stringContaining('had nothing to do'),
      });
  });

  it('cloud-files: skip off macOS; fail for an evicted database file; ok otherwise', () => {
    fs.writeFileSync(path.join(root, 'data', 'quilltap.db'), 'x');
    expect(checks.cloudFilesCheck({ resolved: resolved() }, { platform: 'linux' }).status).toBe('skip');
    const evicted = () => ({ size: 4096, blocks: 0 });
    expect(checks.cloudFilesCheck({ resolved: resolved() }, { platform: 'darwin', stat: evicted }))
      .toMatchObject({ status: 'fail', hint: expect.stringContaining('file-verify') });
    const local = () => ({ size: 4096, blocks: 8 });
    expect(checks.cloudFilesCheck({ resolved: resolved() }, { platform: 'darwin', stat: local }).status).toBe('ok');
  });

  it('disk: warn under 1 GiB free; ok above; skip when it cannot be read', () => {
    const GiB = 1024 * 1024 * 1024;
    expect(checks.diskCheck({ resolved: resolved() }, { statfs: () => ({ bavail: GiB / 4096 / 2, bsize: 4096 }) }).status).toBe('warn');
    expect(checks.diskCheck({ resolved: resolved() }, { statfs: () => ({ bavail: (5 * GiB) / 4096, bsize: 4096 }) }).status).toBe('ok');
    expect(checks.diskCheck({ resolved: resolved() }, { statfs: () => { throw new Error('ENOSYS'); } }).status).toBe('skip');
  });
});

// ---------- doctor, end to end ----------

describe('doctor', () => {
  it('exits 0 with warnings, and its report matches its schema', async () => {
    const r = await runLine(['doctor', ...D(), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.checks.map((c) => c.id)).toEqual([
      'node', 'instance', 'native-driver', 'key', 'databases', 'lock', 'server', 'versions', 'migrations', 'cloud-files', 'disk',
    ]);
    expect(r.json.data.summary.fail).toBe(0);
    expect(validate(schema('DoctorReport'), r.json.data)).toEqual([]);
  });

  it('any failed check is PROBLEMS_FOUND (exit 8), the report as error.details', async () => {
    const r = await runLine(['doctor', '--data-dir', path.join(root, 'nowhere'), '--json']);
    expect(r.code).toBe(8);
    expect(r.json.error).toMatchObject({ code: 'PROBLEMS_FOUND', message: expect.stringMatching(/check(s)? failed\.$/) });
    expect(r.json.error.details.checks.find((c) => c.id === 'instance').status).toBe('fail');
    expect(validate(schema('DoctorReport'), r.json.error.details)).toEqual([]);
  });

  it('prints one line per check and a count in text mode, then the error', async () => {
    const r = await runLine(['doctor', '--data-dir', path.join(root, 'nowhere')]);
    expect(r.code).toBe(8);
    expect(r.stdout).toMatch(/^FAIL\s+instance\s+/m);
    expect(r.stdout).toMatch(/^\d+ ok, \d+ info, \d+ warnings?, \d+ failed, \d+ skipped\.$/m);
    expect(r.stderr).toMatch(/^Error: \d+ checks? failed\./m);
  });
});
