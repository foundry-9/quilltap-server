/**
 * Universal-flag parsing and server-port resolution for the HTTP diagnostic
 * tools (anchor-probe, recall-replay, memory-diff), and for `docs`, `sync` and
 * `db characters`, which used to call port 3000 whatever the named instance's
 * lock said (#490, the port half).
 *
 * @jest-environment node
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

const { resolveServerPort } = require('../lock-helpers');
const { invoke, parse, contextFor } = require('./helpers/invoke');
const { run } = require('../cli/dispatch');

describe.each(['anchor-probe', 'recall-replay', 'memory-diff'])('%s flag parsing', (name) => {
  it.each([
    [['--instance', 'V4test', 'ID']],
    [['ID', '--instance', 'V4test']],
    [['-i', 'V4test', 'ID']],
    [['ID', '-i', 'V4test']],
  ])('accepts the instance flag around the positional id (%j)', (args) => {
    const parsed = parse([name, ...args]);
    expect(parsed.globals.instance).toBe('V4test');
    expect(parsed.args).toEqual(['ID']);
  });

  it.each([
    [['--data-dir', '/x/y', 'ID']],
    [['ID', '-d', '/x/y']],
  ])('accepts the data-dir flag (%j)', (args) => {
    const parsed = parse([name, ...args]);
    expect(parsed.globals.dataDir).toBe('/x/y');
    expect(parsed.args).toEqual(['ID']);
  });

  it('accepts --passphrase without treating its value as the id', () => {
    expect(parse([name, '--passphrase', 'hunter2', 'ID']).args).toEqual(['ID']);
    expect(parse([name, 'ID', '--passphrase', 'hunter2']).args).toEqual(['ID']);
  });

  it('leaves the port undefined unless --port is given', () => {
    expect(parse([name, 'ID']).globals.port).toBeUndefined();
    expect(parse([name, 'ID', '--port', '3005']).globals.port).toBe(3005);
  });
});

/** The port a server-backed command would call, from these global flags, through the dispatcher's context. */
function portFor(globalFlags) {
  const ctx = contextFor(['docs', 'scan', 'Lore', ...globalFlags]);
  return resolveServerPort({ port: ctx.globals.port, resolved: ctx.namedInstance() });
}

describe('resolveServerPort', () => {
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

  it('defaults to 3000 with no flags at all', () => {
    expect(portFor([])).toMatchObject({ port: 3000, source: 'default', note: null });
  });

  it('lets an explicit --port win over a live lock', () => {
    writeLock({ port: 3005 });
    expect(portFor(['--port', '4000', '--data-dir', root])).toMatchObject({ port: 4000, source: 'flag' });
  });

  it('uses the port from a live lock and says so', () => {
    writeLock({ port: 3005 });
    const r = portFor(['--data-dir', root]);
    expect(r).toMatchObject({ port: 3005, source: 'lock' });
    expect(r.note).toContain('3005');
  });

  it('falls back to 3000 when the live lock records no port', () => {
    writeLock();
    const r = portFor(['--data-dir', root]);
    expect(r).toMatchObject({ port: 3000, source: 'default', note: null });
    expect(r.hint).toContain('records no port');
  });

  it('ignores the port of a stale lock', () => {
    writeLock({ pid: 2 ** 22 + 12345, port: 3005 });
    const r = portFor(['--data-dir', root]);
    expect(r.port).toBe(3000);
    expect(r.hint).toContain('stale');
  });

  it('falls back to 3000 when there is no lock', () => {
    const r = portFor(['--data-dir', root]);
    expect(r.port).toBe(3000);
    expect(r.hint).toContain('no instance lock');
  });

  it('rejects --instance together with --data-dir', () => {
    expect(() => portFor(['--instance', 'x', '--data-dir', root])).toThrow(/not both/);
  });
});

describe('docs, sync and db characters take the port from the lock (#490)', () => {
  let root;
  let server;
  let fetchedUrls;

  beforeAll(() => {
    server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  });
  afterAll(() => server.kill());

  function writeLiveLock(port) {
    const now = new Date().toISOString();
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

  function okResponse(body) {
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-port-cmds-'));
    fs.mkdirSync(path.join(root, 'data'));
    fetchedUrls = [];
    global.fetch = jest.fn(async (url) => {
      fetchedUrls.push(String(url));
      return okResponse({
        data: {
          scanResult: {},
          summary: { failed: 0, conflicts: 0 },
          actions: [],
          warnings: [],
          elapsedMs: 1,
          dryRun: false,
        },
      });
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
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toMatch(/^http:\/\/localhost:3005\//);
  });

  it('docs accepts -p for the port', async () => {
    await invoke(['docs', 'scan', STORE_ID, '-p', '3007']);
    expect(fetchedUrls[0]).toMatch(/^http:\/\/localhost:3007\//);
  });

  it('sync --data-dir calls the port the lock records', async () => {
    writeLiveLock(3005);
    // Phase 3: sync returns its report instead of calling process.exit(0).
    await invoke(['sync', 'Lore', path.join(root, 'out'), '--data-dir', root]);
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toMatch(/^http:\/\/localhost:3005\//);
  });

  it.each(['abc', '0', '70000'])('sync refuses --port %s (a usage error, exit 2) instead of falling back to 3000', async (bad) => {
    expect(await run(['sync', 'Lore', path.join(root, 'out'), '--port', bad])).toBe(2);
    expect(fetchedUrls).toEqual([]);
  });

  it.each([['archive'], ['rehydrate']])('db characters %s calls the port the lock records', async (verb) => {
    writeLiveLock(3005);
    const { runVerb } = require('../db-commands');
    const charDb = {
      prepare: () => ({ get: () => ({ id: CHAR_ID, name: 'Lorian' }), all: () => [] }),
      close: () => {},
    };
    const argv = ['db', 'characters', verb, CHAR_ID, '--write', '--data-dir', root];
    const ctx = {
      dataDir: path.join(root, 'data'),
      pepper: null,
      cli: contextFor(argv),
      openMain: () => charDb,
      openMounts: () => { throw new Error('none'); },
    };
    const parsed = parse(argv);
    await runVerb(parsed.entry.handler[1], parsed, ctx);
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toMatch(/^http:\/\/localhost:3005\//);
  });

  it('db characters export of a live character calls the port the lock records', async () => {
    writeLiveLock(3005);
    const { runVerb } = require('../db-commands');
    const charDb = {
      prepare: (sql) => ({
        get: () => (/archivedAt/.test(sql) ? { archivedAt: null, archiveFileId: null } : { id: CHAR_ID, name: 'Lorian' }),
        all: () => [{ name: 'archivedAt' }],
      }),
      close: () => {},
    };
    const argv = ['db', 'characters', 'export', CHAR_ID, '--out', path.join(root, 'x.qtap'), '--data-dir', root];
    const ctx = {
      dataDir: path.join(root, 'data'),
      pepper: null,
      cli: contextFor(argv),
      openMain: () => charDb,
      openMounts: () => { throw new Error('none'); },
    };
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    await runVerb('charactersExport', parse(argv), ctx);
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toMatch(/^http:\/\/localhost:3005\//);
  });
});
