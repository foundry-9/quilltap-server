/**
 * The CLI's server client, lib/cli/server-client.js (spec 4.17 CLI surface,
 * §5.6): where it looks for the server, the identity check against the
 * instance's lock, its errors, and its time limits.
 *
 * The lookup is pure and runs here. Everything that touches the network runs
 * in a child Node process (helpers/server-client-runner.js), because the Jest
 * setup replaces this process's `fetch`; the stub HTTP servers run here, so
 * the child is spawned without blocking.
 */

'use strict';

const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { locateServer, localBaseUrl, httpError, STATUS_PATH } = require('../cli/server-client');
const { writeServerLock, statusBody } = require('./helpers/server-stub');

const RUNNER = path.join(__dirname, 'helpers', 'server-client-runner.js');

/** Run one client call in a child process; resolves with its JSON outcome. */
function runClient(call) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER, JSON.stringify(call)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', () => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(`runner printed no JSON:\n${stdout}\n${stderr}`));
      }
    });
  });
}

/**
 * A stub server. `routes` maps a path (without the query) to
 * `(req, body) => [status, json]`, or to 'hang' (accept, never answer).
 * Returns `{ port, url, requests, close }`.
 */
async function stubServer(routes) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, body });
      const route = routes[req.url.replace(/\?.*$/, '')];
      if (route === 'hang') return;
      if (!route) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"error":"Not found"}');
        return;
      }
      const [status, json, type = 'application/json'] = route(req, body);
      res.writeHead(status, { 'Content-Type': type });
      res.end(typeof json === 'string' ? json : JSON.stringify(json));
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://localhost:${port}`,
    requests,
    close: () => new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(resolve);
    }),
  };
}

/** A port nothing listens on: bound once, then closed. */
function closedPort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

let root;
let liveServer;

/** The resolved instance the dispatcher would hand the client. */
function instance(source = 'instance-flag') {
  return { root, dataDir: path.join(root, 'data'), instanceName: 'Sandbox', source };
}

/** A lock held by a live Node process that is not this one (assessLock: active). */
function writeLiveLock(port) {
  return writeServerLock(root, { pid: liveServer.pid, port });
}

beforeAll(() => {
  liveServer = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
});
afterAll(() => liveServer.kill());

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-server-client-'));
  fs.mkdirSync(path.join(root, 'data'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

// ---------- the lookup ----------

describe('locateServer: the lookup order', () => {
  it('--server-url first, then QUILLTAP_URL, then --port, then the lock', () => {
    writeLiveLock(3005);
    const env = { QUILLTAP_URL: 'http://quilltap.example.net:8080/' };
    expect(locateServer({ serverUrl: 'https://box.example.net/qt/', port: 4000 }, instance(), env))
      .toMatchObject({ baseUrl: 'https://box.example.net/qt', source: 'server-url' });
    expect(locateServer({ port: 4000 }, instance(), env))
      .toMatchObject({ baseUrl: 'http://quilltap.example.net:8080', source: 'environment' });
    expect(locateServer({ port: 4000 }, instance(), {})).toMatchObject({ baseUrl: 'http://localhost:4000', source: 'port' });
    expect(locateServer({}, instance(), {})).toMatchObject({ baseUrl: 'http://localhost:3005', source: 'lock' });
  });

  it('carries the instance\'s lock whatever the source, for the identity check', () => {
    writeLiveLock(3005);
    expect(locateServer({ port: 4000 }, instance(), {}).lock).toMatchObject({ state: 'active', lock: { pid: liveServer.pid } });
  });

  it.each([
    ['no lock', () => {}, 'it has no lock'],
    ['a stale lock', () => writeServerLock(root, { pid: 2 ** 22 + 4321, port: 3005 }), 'its lock is stale'],
    ['a live lock with no port', () => writeLiveLock(null), 'records no port'],
    ['an unreadable lock', () => fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), '{ not json'), 'cannot be read'],
  ])('with %s there is no server, and no port is guessed', (_label, arrange, reason) => {
    arrange();
    const r = locateServer({}, instance(), {});
    expect(r).toMatchObject({ baseUrl: null, source: null });
    expect(r.reason).toContain(reason);
  });

  // What a lock that records the server's bind address adds (#950).
  describe('the address a lock records', () => {
    /** A live lock with `host` beside its port. */
    function writeLiveLockAt(port, host) {
      writeLiveLock(port);
      const file = path.join(root, 'data', 'quilltap.lock');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), host }));
    }

    it.each([
      ['192.168.1.20', 'http://192.168.1.20:3005'],
      ['fd12::20', 'http://[fd12::20]:3005'],
      ['0.0.0.0', 'http://localhost:3005'],
      ['127.0.0.1', 'http://localhost:3005'],
      [42, 'http://localhost:3005'],
    ])('a server bound to %p is called at %s', (host, baseUrl) => {
      writeLiveLockAt(3005, host);
      expect(locateServer({}, instance(), {})).toMatchObject({ baseUrl, source: 'lock' });
    });

    it('--port uses it when it is that server\'s port, and localhost for any other', () => {
      writeLiveLockAt(3005, '192.168.1.20');
      expect(locateServer({ port: 3005 }, instance(), {})).toMatchObject({ baseUrl: 'http://192.168.1.20:3005', source: 'port' });
      expect(locateServer({ port: 4000 }, instance(), {})).toMatchObject({ baseUrl: 'http://localhost:4000', source: 'port' });
    });

    it('--port ignores the address of a stale lock', () => {
      writeServerLock(root, { pid: 2 ** 22 + 4321, port: 3005 });
      const file = path.join(root, 'data', 'quilltap.lock');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), host: '192.168.1.20' }));
      expect(locateServer({ port: 3005 }, instance(), {})).toMatchObject({ baseUrl: 'http://localhost:3005', source: 'port' });
    });
  });

  it.each([['not a url'], ['ftp://example.net'], ['http://localhost:3005/?x=1']])('refuses %p as --server-url (BAD_VALUE, exit 2)', (bad) => {
    expect(() => locateServer({ serverUrl: bad }, instance(), {})).toThrow(expect.objectContaining({ code: 'BAD_VALUE', exitCode: 2 }));
  });
});

describe('localBaseUrl: the address a server is bound to, as a URL', () => {
  it.each([
    [undefined, 'localhost'], [null, 'localhost'], ['', 'localhost'], ['  ', 'localhost'],
    ['localhost', 'localhost'], ['LOCALHOST', 'localhost'], ['127.0.0.1', 'localhost'], ['0.0.0.0', 'localhost'], ['0', 'localhost'],
    ['::', 'localhost'], ['[::]', 'localhost'], ['0:0:0:0:0:0:0:0', 'localhost'], ['::1', 'localhost'],
    ['192.168.1.20', '192.168.1.20'], [' 192.168.1.20 ', '192.168.1.20'], ['127.0.0.2', '127.0.0.2'],
    ['fd12::20', '[fd12::20]'], ['[fd12::20]', '[fd12::20]'], ['nas.local', 'nas.local'],
    // Not an address a URL (or the browser's command line) can carry.
    ['fe80::1%en0', 'localhost'], ['a b', 'localhost'], ['me@example.net', 'localhost'], ['example.net/x', 'localhost'],
    ['$(id)', 'localhost'], ['a"b', 'localhost'], ['999.1.1.1', 'localhost'],
  ])('%p -> %s', (bind, host) => {
    expect(localBaseUrl(3005, bind)).toBe(`http://${host}:3005`);
  });
});

// ---------- the identity check ----------

describe('findServer: the identity check', () => {
  let stub;
  afterEach(async () => { if (stub) await stub.close(); stub = null; });

  /** A stub answering its status as the holder of `lock`. */
  async function serverHolding(lock, extra = {}) {
    stub = await stubServer({ [STATUS_PATH]: () => [200, statusBody(lock, extra)] });
    return stub;
  }

  it('confirms the server the lock names (found through the lock)', async () => {
    let held = null;
    stub = await stubServer({ [STATUS_PATH]: () => [200, statusBody(held)] });
    held = writeLiveLock(stub.port);
    const r = await runClient({ fn: 'findServer', instance: instance() });
    expect(r).toMatchObject({ ok: true, value: { baseUrl: stub.url, source: 'lock', identity: 'confirmed', warnings: [] } });
    expect(stub.requests).toEqual([{ method: 'GET', url: STATUS_PATH, body: '' }]);
  });

  it('confirms the server --port names when it holds the instance\'s lock', async () => {
    const held = writeServerLock(root);
    const s = await serverHolding(held);
    const r = await runClient({ fn: 'findServer', globals: { port: s.port }, instance: instance() });
    expect(r.value).toMatchObject({ source: 'port', identity: 'confirmed' });
  });

  it('WRONG_INSTANCE (exit 6) when another instance\'s server answers', async () => {
    writeServerLock(root, { startedAt: '2026-12-07T09:00:00.000Z' });
    const s = await serverHolding({ pid: 5120, startedAt: '2026-12-07T09:12:44.000Z' });
    const r = await runClient({ fn: 'findServer', globals: { port: s.port }, instance: instance() });
    expect(r.error).toMatchObject({ code: 'WRONG_INSTANCE', exitCode: 6 });
    expect(r.error.message).toContain(`The server at ${s.url} is not the one holding instance "Sandbox"`);
    expect(r.error.message).toContain('it reports process 5120, started 2026-12-07T09:12:44.000Z');
    expect(r.error.hint).toContain('--port or --server-url');
  });

  it('WRONG_INSTANCE when a named instance has no lock and a server answers', async () => {
    const s = await serverHolding({ pid: 5120, startedAt: '2026-12-07T09:12:44.000Z' });
    const r = await runClient({ fn: 'findServer', globals: { port: s.port }, instance: instance() });
    expect(r.error).toMatchObject({ code: 'WRONG_INSTANCE' });
    expect(r.error.message).toContain('"Sandbox" has no lock');
  });

  it('unchecked, with a warning, when no lock can be read and no instance was named (a remote server)', async () => {
    const s = await serverHolding({ pid: 5120, startedAt: '2026-12-07T09:12:44.000Z' });
    const r = await runClient({ fn: 'findServer', globals: { serverUrl: s.url }, instance: instance('platform-default') });
    expect(r.value).toMatchObject({ source: 'server-url', identity: 'unchecked' });
    expect(r.value.warnings).toEqual([expect.objectContaining({ code: 'IDENTITY_UNCHECKED' })]);
  });

  it('a 404 (a server older than the endpoint) warns and proceeds: identity unsupported', async () => {
    writeServerLock(root);
    stub = await stubServer({});
    const r = await runClient({ fn: 'findServer', globals: { port: stub.port }, instance: instance() });
    expect(r.value).toMatchObject({ identity: 'unsupported', status: null });
    expect(r.value.warnings).toEqual([expect.objectContaining({ code: 'IDENTITY_UNCHECKED', message: expect.stringContaining('older than this CLI') })]);
  });

  it('a locked server (locked: true, lock: null) is SERVER_LOCKED (exit 6), not a retry and not WRONG_INSTANCE', async () => {
    writeServerLock(root);
    const s = await serverHolding(null, { locked: true, ready: false });
    const started = Date.now();
    const r = await runClient({ fn: 'findServer', globals: { port: s.port }, instance: instance() });
    expect(r.error).toMatchObject({ code: 'SERVER_LOCKED', exitCode: 6 });
    expect(r.error.hint).toContain('Unlock it');
    expect(s.requests).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('an unlocked server that reports no lock (still starting, or #570 after a hot reload) warns and proceeds', async () => {
    writeServerLock(root);
    const s = await serverHolding(null);
    const r = await runClient({ fn: 'findServer', globals: { port: s.port }, instance: instance() });
    expect(r.value).toMatchObject({ identity: 'unchecked' });
    expect(r.value.warnings[0]).toMatchObject({ code: 'IDENTITY_UNCHECKED', message: expect.stringContaining('reports no instance lock') });
  });

  it('something that is not Quilltap answering is WRONG_INSTANCE', async () => {
    writeServerLock(root);
    stub = await stubServer({ [STATUS_PATH]: () => [200, '<html>hello</html>', 'text/html'] });
    const r = await runClient({ fn: 'findServer', globals: { port: stub.port }, instance: instance() });
    expect(r.error).toMatchObject({ code: 'WRONG_INSTANCE', message: expect.stringContaining('did not answer as a Quilltap server') });
  });
});

// ---------- no server, or no answer ----------

describe('findServer: no server, or no answer', () => {
  it('not running: no lock names one (SERVER_NOT_RUNNING, exit 6), and nothing is asked', async () => {
    writeServerLock(root, { pid: 2 ** 22 + 4321, port: 3005 });
    const r = await runClient({ fn: 'findServer', instance: instance() });
    expect(r.error).toMatchObject({ code: 'SERVER_NOT_RUNNING', exitCode: 6 });
    expect(r.error.message).toMatch(/^No Quilltap server is running for instance "Sandbox" \(its lock is stale: .*\)\. Start it with "quilltap start --instance Sandbox" or the desktop app\.$/);
  });

  it('running but unreachable: the lock is live and nothing answers on its port (SERVER_UNREACHABLE)', async () => {
    const port = await closedPort();
    writeLiveLock(port);
    const r = await runClient({ fn: 'findServer', instance: instance(), opts: { why: '"stores scan" needs the running server.' } });
    expect(r.error).toMatchObject({ code: 'SERVER_UNREACHABLE', exitCode: 6 });
    expect(r.error.message).toBe(
      `Instance "Sandbox" is held by a running server (process ${liveServer.pid}, port ${port}), ` +
      `but nothing answered at http://localhost:${port} (the connection was refused). It may still be starting.`,
    );
    expect(r.error.hint.split('\n')).toEqual(['"stores scan" needs the running server.', 'Check "quilltap status --instance Sandbox".']);
  });

  it('nothing at --port is SERVER_UNREACHABLE, naming where the address came from', async () => {
    const port = await closedPort();
    const r = await runClient({ fn: 'findServer', globals: { port }, instance: instance() });
    expect(r.error).toMatchObject({ code: 'SERVER_UNREACHABLE', message: `Nothing answered at http://localhost:${port} (from --port) (the connection was refused).` });
  });

  it('a server that accepts and never answers times out (the identity check\'s limit)', async () => {
    writeServerLock(root);
    const stub = await stubServer({ [STATUS_PATH]: 'hang' });
    try {
      const r = await runClient({ fn: 'findServer', globals: { port: stub.port }, instance: instance(), opts: { probeTimeoutMs: 300 } });
      expect(r.error).toMatchObject({ code: 'SERVER_UNREACHABLE', message: `Nothing answered at ${stub.url} (from --port) within 300 ms.` });
    } finally {
      await stub.close();
    }
  });
});

// ---------- requests ----------

describe('client.request', () => {
  let stub;
  let held;
  beforeEach(() => { held = writeServerLock(root); });
  afterEach(async () => { if (stub) await stub.close(); stub = null; });

  async function serve(routes) {
    stub = await stubServer({ [STATUS_PATH]: () => [200, statusBody(held)], ...routes });
    return stub;
  }

  it('sends JSON and returns the parsed answer', async () => {
    await serve({ '/api/v1/memories': (req, body) => [200, { echo: JSON.parse(body), method: req.method }] });
    const r = await runClient({
      fn: 'request', globals: { port: stub.port }, instance: instance(),
      request: { method: 'POST', path: '/api/v1/memories?action=search', opts: { body: { query: 'brass key' } } },
    });
    expect(r.value).toEqual({ echo: { query: 'brass key' }, method: 'POST' });
    expect(stub.requests.map((q) => q.url)).toEqual([STATUS_PATH, '/api/v1/memories?action=search']);
  });

  it('returns the bytes with as: buffer', async () => {
    await serve({ '/api/v1/system/tools': () => [200, 'QTAP-BYTES', 'application/octet-stream'] });
    const r = await runClient({
      fn: 'request', globals: { port: stub.port }, instance: instance(),
      request: { method: 'POST', path: '/api/v1/system/tools?action=export', opts: { body: {}, as: 'buffer' } },
    });
    expect(r.value).toEqual({ buffer: 'QTAP-BYTES' });
  });

  it.each([
    [400, { error: 'Unknown action: frobnicate' }, 'BAD_REQUEST', 2, "(is the server older than this CLI? 'frobnicate' needs a matching Quilltap server)"],
    [404, { error: 'Chat not found' }, 'NOT_FOUND', 3, 'Chat not found'],
    [409, { error: 'Destination already exists', code: 'DEST_EXISTS' }, 'DEST_EXISTS', 7, 'Destination already exists'],
    [423, { error: 'Locked' }, 'LOCKED', 5, 'Locked'],
    [500, { error: 'boom' }, 'SERVER_ERROR', 1, 'boom'],
  ])('maps HTTP %i to %s', async (status, body, code, exit, text) => {
    await serve({ '/api/v1/memories': () => [status, body] });
    const r = await runClient({
      fn: 'request', globals: { port: stub.port }, instance: instance(),
      request: { method: 'POST', path: '/api/v1/memories?action=frobnicate', opts: { body: {}, action: 'frobnicate' } },
    });
    expect(r.error).toMatchObject({ code, exitCode: exit });
    expect(r.error.message).toContain(text);
    expect(r.error.details).toMatchObject({ status });
  });

  it('times out a request the server never answers', async () => {
    await serve({ '/api/v1/memories': 'hang' });
    const r = await runClient({
      fn: 'request', globals: { port: stub.port }, instance: instance(),
      request: { method: 'POST', path: '/api/v1/memories?action=maintain', opts: { body: {}, timeoutMs: 300, why: 'Maintenance runs inside the server.' } },
    });
    expect(r.error).toMatchObject({ code: 'SERVER_UNREACHABLE', exitCode: 6 });
    expect(r.error.message).toBe(`The server at ${stub.url} did not answer POST /api/v1/memories within 300 ms.`);
    expect(r.error.hint).toContain('Maintenance runs inside the server.');
  });
});

describe('httpError', () => {
  it('adds a validation failure\'s details to the message, after the prefix', () => {
    const err = httpError(400, { error: 'Validation failed', details: [{ path: ['tuning', 'boostCap'], message: 'Expected number' }] }, { prefix: 'Replay failed' });
    expect(err).toMatchObject({ code: 'BAD_REQUEST', exitCode: 2, message: 'Replay failed: Validation failed: tuning.boostCap Expected number' });
  });
});

// ---------- needsServer ----------

describe('connect: the entry\'s needsServer', () => {
  it('always: no server is exit 6', async () => {
    const r = await runClient({ fn: 'connect', instance: instance(), opts: { need: 'always' } });
    expect(r.error).toMatchObject({ code: 'SERVER_NOT_RUNNING', exitCode: 6 });
  });

  it('optional: no server is a NO_SERVER warning, and the command carries on without it', async () => {
    const r = await runClient({ fn: 'connect', instance: instance(), opts: { need: 'optional' } });
    expect(r).toMatchObject({ ok: true, value: null });
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'NO_SERVER', message: expect.stringContaining('Carried on without the server.') })]);
  });

  it('notes where the port came from when the lock gave it', async () => {
    const stub = await stubServer({});
    try {
      writeLiveLock(stub.port);
      const r = await runClient({ fn: 'connect', instance: instance() });
      expect(r.value).toMatchObject({ source: 'lock', identity: 'unsupported' });
      expect(r.notes).toEqual([`Using the server at ${stub.url} (from the instance lock)`]);
    } finally {
      await stub.close();
    }
  });
});

// ---------- status's view ----------

describe('describeServer (status and doctor)', () => {
  it('is null when no server is found', async () => {
    expect((await runClient({ fn: 'describeServer', instance: instance() })).value).toBeNull();
  });

  it('reports a confirmed server\'s version and uptime, and never throws for its state', async () => {
    const held = writeServerLock(root);
    const stub = await stubServer({ [STATUS_PATH]: () => [200, statusBody(held, { version: '4.17.2', uptimeSeconds: 7260 })] });
    const other = await stubServer({ [STATUS_PATH]: () => [200, statusBody({ pid: 1, startedAt: 'x' })] });
    try {
      const ok = await runClient({ fn: 'describeServer', globals: { port: stub.port }, instance: instance() });
      expect(ok.value).toMatchObject({ url: stub.url, reachable: true, identity: 'confirmed', version: '4.17.2', uptimeSeconds: 7260, ready: true, locked: false, problem: null });
      const wrong = await runClient({ fn: 'describeServer', globals: { port: other.port }, instance: instance() });
      expect(wrong).toMatchObject({ ok: true, value: { identity: 'wrong-instance', problem: { code: 'WRONG_INSTANCE' } } });
    } finally {
      await stub.close();
      await other.close();
    }
  });
});

// ---------- start -o ----------

describe('waitForServer (start -o)', () => {
  it('resolves true once the status endpoint answers', async () => {
    const stub = await stubServer({ [STATUS_PATH]: () => [200, statusBody(null)] });
    try {
      expect((await runClient({ fn: 'waitForServer', baseUrl: stub.url, opts: { timeoutMs: 3000, intervalMs: 50 } })).value).toBe(true);
    } finally {
      await stub.close();
    }
  });

  it('resolves false when nothing answers within its time', async () => {
    const port = await closedPort();
    const r = await runClient({ fn: 'waitForServer', baseUrl: `http://localhost:${port}`, opts: { timeoutMs: 400, intervalMs: 50 } });
    expect(r.value).toBe(false);
  });
});
