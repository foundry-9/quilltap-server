/**
 * Universal-flag parsing and server lookup for the HTTP diagnostic tools
 * (anchor-probe, recall-replay, memory-diff), and for `docs`, `sync` and
 * `characters`, which used to call port 3000 whatever the named instance's
 * lock said (#490). The lookup is the server client's `locateServer`
 * (lib/cli/server-client.js): --port, else the port of a live lock, else no
 * server at all; no port is guessed. server-client.test.js covers the rest of
 * the client (the identity check, the errors, the time limits).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const STORE_ID = '11111111-2222-3333-4444-555555555555';
const CHAR_ID = '66666666-7777-8888-9999-000000000000';

// The store `docs` and `sync` resolve, read from a stand-in mount index. The
// rest of db-helpers is real, so `--data-dir` resolves as it does in use.
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  loadDbKey: async () => null,
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: () => (/sqlite_master/.test(sql)
        ? { ok: 1 }
        : { id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database', basePath: null }),
      all: () => [{ id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database', basePath: null }],
    }),
    close: () => {},
  }),
}));

const { locateServer } = require('../cli/server-client');
const { invoke, parse, contextFor } = require('./helpers/invoke');
const { fetchWithStatus, jsonResponse, isStatusUrl } = require('./helpers/server-stub');
const { run } = require('../cli/dispatch');

describe.each(['anchor-probe', 'recall-replay', 'memory-diff'])('dev %s flag parsing', (name) => {
  it.each([
    [['--instance', 'V4test', 'ID']],
    [['ID', '--instance', 'V4test']],
    [['-i', 'V4test', 'ID']],
    [['ID', '-i', 'V4test']],
  ])('accepts the instance flag around the positional id (%j)', (args) => {
    const parsed = parse(['dev', name, ...args]);
    expect(parsed.globals.instance).toBe('V4test');
    expect(parsed.args).toEqual(['ID']);
  });

  it.each([
    [['--data-dir', '/x/y', 'ID']],
    [['ID', '-d', '/x/y']],
  ])('accepts the data-dir flag (%j)', (args) => {
    const parsed = parse(['dev', name, ...args]);
    expect(parsed.globals.dataDir).toBe('/x/y');
    expect(parsed.args).toEqual(['ID']);
  });

  it('accepts --passphrase without treating its value as the id', () => {
    expect(parse(['dev', name, '--passphrase', 'hunter2', 'ID']).args).toEqual(['ID']);
    expect(parse(['dev', name, 'ID', '--passphrase', 'hunter2']).args).toEqual(['ID']);
  });

  it('leaves the port undefined unless --port is given', () => {
    expect(parse(['dev', name, 'ID']).globals.port).toBeUndefined();
    expect(parse(['dev', name, 'ID', '--port', '3005']).globals.port).toBe(3005);
  });
});

/** Where a server-backed command would look for its server, from these global flags, through the dispatcher's context. */
function serverFor(globalFlags) {
  const ctx = contextFor(['docs', 'scan', 'Lore', ...globalFlags]);
  return locateServer(ctx.globals, ctx.instance(), {});
}

describe('locateServer', () => {
  let root;
  let lockPath;
  // The live server a lock names: a Node process that is not this one. A lock
  // carrying the asker's own PID is no live holder (lock-helpers' assessLock).
  let server;

  beforeAll(() => {
    server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  });
  afterAll(() => server.kill());

  function writeLock(overrides = {}) {
    const now = new Date().toISOString();
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: server.pid,
      hostname: os.hostname(),
      startedAt: now,
      lastHeartbeat: now,
      environment: 'local',
      processTitle: 'node',
      processArgv0: process.argv[0],
      history: [],
      ...overrides,
    }));
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-port-test-'));
    fs.mkdirSync(path.join(root, 'data'));
    lockPath = path.join(root, 'data', 'quilltap.lock');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('finds no server, and guesses no port, when no flag names one and the instance has no lock', () => {
    expect(serverFor(['--data-dir', root])).toMatchObject({ baseUrl: null, source: null });
    expect(serverFor(['--data-dir', root]).reason).toContain('no lock');
  });

  it('lets an explicit --port win over a live lock', () => {
    writeLock({ port: 3005 });
    expect(serverFor(['--port', '4000', '--data-dir', root])).toMatchObject({ baseUrl: 'http://localhost:4000', source: 'port' });
  });

  it('uses the port from a live lock', () => {
    writeLock({ port: 3005 });
    expect(serverFor(['--data-dir', root])).toMatchObject({ baseUrl: 'http://localhost:3005', source: 'lock' });
  });

  it('finds no server when the live lock records no port', () => {
    writeLock();
    const r = serverFor(['--data-dir', root]);
    expect(r.baseUrl).toBeNull();
    expect(r.reason).toContain('records no port');
  });

  it('ignores the port of a stale lock', () => {
    writeLock({ pid: 2 ** 22 + 12345, port: 3005 });
    const r = serverFor(['--data-dir', root]);
    expect(r.baseUrl).toBeNull();
    expect(r.reason).toContain('stale');
  });

  it('rejects --instance together with --data-dir', () => {
    expect(() => serverFor(['--instance', 'x', '--data-dir', root])).toThrow(/not both/);
  });
});

describe('docs, sync and characters take the port from the lock (#490)', () => {
  let root;
  let server;
  let fetchedUrls;

  beforeAll(() => {
    server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  });
  afterAll(() => server.kill());

  // The lock the server holds; its status endpoint reports the same pair.
  let held;

  function writeLiveLock(port) {
    const now = new Date().toISOString();
    held = { pid: server.pid, startedAt: now };
    fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), JSON.stringify({
      pid: server.pid,
      hostname: os.hostname(),
      startedAt: now,
      lastHeartbeat: now,
      environment: 'local',
      processTitle: 'node',
      processArgv0: process.argv[0],
      history: [],
      port,
    }));
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-port-cmds-'));
    fs.mkdirSync(path.join(root, 'data'));
    fetchedUrls = [];
    held = null;
    // The server answers its status as the holder of the lock written by the
    // test (or, with no lock, as holding none), and every request the same.
    global.fetch = jest.fn(async (url, init) => {
      fetchedUrls.push(String(url));
      return fetchWithStatus(held, async () => jsonResponse(200, {
        data: {
          scanResult: {},
          summary: { failed: 0, conflicts: 0 },
          actions: [],
          warnings: [],
          elapsedMs: 1,
          dryRun: false,
        },
      }))(url, init);
    });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('docs scan --data-dir calls the port the lock records', async () => {
    writeLiveLock(3005);
    await invoke(['docs', 'scan', STORE_ID, '--data-dir', root]);
    expect(fetchedUrls.every((u) => u.startsWith('http://localhost:3005/'))).toBe(true);
    expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toHaveLength(1);
  });

  it('docs accepts -p for the port', async () => {
    await invoke(['docs', 'scan', STORE_ID, '-p', '3007', '--data-dir', root]);
    expect(fetchedUrls.every((u) => u.startsWith('http://localhost:3007/'))).toBe(true);
    expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toHaveLength(1);
  });

  it('docs with no port and no live lock calls nothing: no port is guessed (exit 6)', async () => {
    const err = await invoke(['docs', 'scan', STORE_ID, '--data-dir', root]).then(() => null, (e) => e);
    expect(err).toMatchObject({ code: 'SERVER_NOT_RUNNING', exitCode: 6 });
    expect(fetchedUrls).toEqual([]);
  });

  it('stores sync --data-dir calls the port the lock records', async () => {
    writeLiveLock(3005);
    // Phase 3: sync returns its report instead of calling process.exit(0).
    await invoke(['stores', 'sync', 'Lore', path.join(root, 'out'), '--data-dir', root]);
    expect(fetchedUrls.every((u) => u.startsWith('http://localhost:3005/'))).toBe(true);
    expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toHaveLength(1);
  });

  it.each(['abc', '0', '70000'])('stores sync refuses --port %s (a usage error, exit 2) instead of falling back to 3000', async (bad) => {
    expect(await run(['stores', 'sync', 'Lore', path.join(root, 'out'), '--port', bad])).toBe(2);
    expect(fetchedUrls).toEqual([]);
  });

  it.each([['archive'], ['rehydrate']])('characters %s calls the port the lock records', async (verb) => {
    writeLiveLock(3005);
    const { runVerb } = require('../db-commands');
    const charDb = {
      prepare: () => ({ get: () => ({ id: CHAR_ID, name: 'Lorian' }), all: () => [] }),
      close: () => {},
    };
    const argv = ['characters', verb, CHAR_ID, '--write', '--data-dir', root];
    const ctx = {
      dataDir: path.join(root, 'data'),
      pepper: null,
      cli: contextFor(argv),
      openMain: () => charDb,
      openMounts: () => { throw new Error('none'); },
    };
    const parsed = parse(argv);
    await runVerb(parsed.entry.handler[1], parsed, ctx);
    expect(fetchedUrls.every((u) => u.startsWith('http://localhost:3005/'))).toBe(true);
    expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toHaveLength(1);
  });

  it('characters export of a live character calls the port the lock records', async () => {
    writeLiveLock(3005);
    const { runVerb } = require('../db-commands');
    const charDb = {
      prepare: (sql) => ({
        get: () => (/archivedAt/.test(sql) ? { archivedAt: null, archiveFileId: null } : { id: CHAR_ID, name: 'Lorian' }),
        all: () => [{ name: 'archivedAt' }],
      }),
      close: () => {},
    };
    const argv = ['characters', 'export', CHAR_ID, '--out', path.join(root, 'x.qtap'), '--data-dir', root];
    const ctx = {
      dataDir: path.join(root, 'data'),
      pepper: null,
      cli: contextFor(argv),
      openMain: () => charDb,
      openMounts: () => { throw new Error('none'); },
    };
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    await runVerb('charactersExport', parse(argv), ctx);
    expect(fetchedUrls.every((u) => u.startsWith('http://localhost:3005/'))).toBe(true);
    expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toHaveLength(1);
  });
});
