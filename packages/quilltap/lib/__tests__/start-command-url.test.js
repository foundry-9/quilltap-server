/**
 * The address `quilltap start` prints, polls and opens (#950): the one the
 * server was told to bind, not `localhost` whatever `--host` says. The server
 * itself, the download and the native modules are stood in for; the URL is
 * the real `localBaseUrl`'s.
 */

'use strict';

const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockFork = jest.fn();
const mockExec = jest.fn();
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  fork: (...args) => mockFork(...args),
  exec: (...args) => mockExec(...args),
}));

const mockEnsureStandalone = jest.fn();
jest.mock('../download-manager', () => ({
  getCacheRoot: () => '/nowhere',
  ensureStandalone: (...args) => mockEnsureStandalone(...args),
  markInUse: () => {},
  clearInUse: () => {},
  pruneCache: () => [],
}));

jest.mock('../native-modules', () => ({
  resolveModuleDir: () => null,
  linkModuleInto: () => {},
  ensureNativeModules: () => {},
}));

const { handlers } = require('../start-command');
const output = require('../cli/output');
const { parse, contextFor } = require('./helpers/invoke');
const { jsonResponse } = require('./helpers/server-stub');

let root;
let savedHost;
const realFetch = global.fetch;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-start-url-'));
  fs.writeFileSync(path.join(root, 'server.js'), '');
  mockEnsureStandalone.mockResolvedValue(root);
  savedHost = process.env.QUILLTAP_HOST;
  delete process.env.QUILLTAP_HOST;
  mockExec.mockReset();
  mockFork.mockReset();
  global.fetch = jest.fn(async () => jsonResponse(200, {}));
});

afterEach(() => {
  output.resetCurrent();
  global.fetch = realFetch;
  if (savedHost === undefined) delete process.env.QUILLTAP_HOST;
  else process.env.QUILLTAP_HOST = savedHost;
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * Run the start handler with a server that exits once the browser was opened
 * (or soon, without -o). Returns what it printed.
 */
async function start(args) {
  mockFork.mockImplementation(() => {
    const child = new EventEmitter();
    child.kill = () => true;
    if (args.includes('-o')) mockExec.mockImplementation(() => { child.emit('exit', 0, null); });
    else setImmediate(() => child.emit('exit', 0, null));
    return child;
  });
  let stdout = '';
  const argv = ['start', '--data-dir', root, ...args];
  const ctx = contextFor(argv);
  const parsed = parse(argv);
  output.setCurrent(output.createOutput({ stdout: { write: (chunk) => { stdout += String(chunk); return true; } } }));
  await handlers.start({ args: parsed.args, flags: parsed.flags, globals: parsed.globals }, ctx);
  return stdout;
}

it('prints, polls and opens the address --host names', async () => {
  const stdout = await start(['--host', '192.168.1.20', '--port', '3005', '-o']);
  expect(mockFork.mock.calls[0][2].env).toMatchObject({ QUILLTAP_HOST: '192.168.1.20', PORT: '3005' });
  expect(stdout).toContain('URL:       http://192.168.1.20:3005\n');
  expect(global.fetch.mock.calls[0][0]).toBe('http://192.168.1.20:3005/api/v1/system/status');
  expect(mockExec.mock.calls[0][0]).toContain('"http://192.168.1.20:3005"');
});

it('uses QUILLTAP_HOST when there is no --host', async () => {
  process.env.QUILLTAP_HOST = '192.168.1.20';
  expect(await start([])).toContain('URL:       http://192.168.1.20:3000\n');
});

it.each([[[]], [['--host', '0.0.0.0']], [['--host', '127.0.0.1']]])('prints localhost for %j', async (args) => {
  expect(await start(args)).toContain('URL:       http://localhost:3000\n');
});
