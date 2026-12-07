/**
 * Store writes need the running server (#502, #530).
 *
 * With nothing answering on `--port`, every `docs` verb that needs the server
 * stops with one message and exit status 6, and a folder-backed store's
 * folder is left exactly as it was. Before this, `write`, `delete`, `mkdir`,
 * `move` and `copy` fell back to raw `fs` calls on the store's folder: a copy
 * was a hard link, `copy --force` onto the same file deleted it, and no
 * store-state rule or atomic write applied.
 *
 * The mount-index database is a stub that knows one folder-backed store whose
 * `basePath` is a scratch folder. The suite's setup replaces `fetch` with a
 * mock, so `fetch` here opens a real TCP connection to the port in the URL and
 * fails the way Node's `fetch` does (a `TypeError` whose `cause` is the socket
 * error). The port was just opened and closed, so the connection is refused as
 * it is when the server is down.
 *
 * Until the no-hand-twins gate (`cli-no-hand-twins.test.ts`) lands, this file
 * also holds that the offline write helpers are gone from the CLI.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const STORE_ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '66666666-7777-8888-9999-000000000000';

// The store's folder, set per test. The db-helpers mock reads it lazily.
let storeDir = '/nowhere';

jest.mock('../db-helpers', () => ({
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nowhere', passphrase: '' }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => 'pepper',
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: (arg) => {
        if (/sqlite_master/.test(sql)) return { ok: 1 };
        const id = arg === OTHER_ID || arg === 'Other' ? OTHER_ID : STORE_ID;
        return {
          id,
          name: id === STORE_ID ? 'Notes' : 'Other',
          mountType: 'filesystem',
          basePath: storeDir,
        };
      },
      all: () => [],
    }),
    close: () => {},
  }),
  findMountByFormerName: () => null,
}));

const { docsCommand } = require('../docs-commands');

const MESSAGE_LINE_2 =
  'Start Quilltap first (quilltap, or quilltap --instance <name>), then run the command again. Pass --port if it runs on another port.';

let closedPort;
let tmpDir;
let stderr;
let stdout;
let exitCodes;
let fetchedUrls;

/** A port that nothing listens on: open one, note it, close it. */
function findClosedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Every file and folder under `dir`, with the bytes of each file. */
function snapshot(dir) {
  const out = {};
  const walk = (rel) => {
    const abs = path.join(dir, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out[`${childRel}/`] = null;
        walk(childRel);
      } else {
        const st = fs.statSync(path.join(dir, childRel));
        out[childRel] = { bytes: fs.readFileSync(path.join(dir, childRel), 'utf8'), nlink: st.nlink };
      }
    }
  };
  walk('');
  return out;
}

/** `fetch` as far as connecting: a refused connection rejects as Node's does. */
function connectOnlyFetch(url) {
  fetchedUrls.push(url);
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: hostname, port: Number(port) });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`something is listening on ${hostname}:${port}`));
    });
    socket.once('error', (err) => reject(new TypeError('fetch failed', { cause: err })));
  });
}

async function run(args) {
  try {
    await docsCommand([...args, '--port', String(closedPort)]);
    return null;
  } catch (e) {
    return e;
  }
}

beforeAll(async () => {
  closedPort = await findClosedPort();
});

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-writes-need-server-'));
  storeDir = path.join(tmpDir, 'store');
  fs.mkdirSync(path.join(storeDir, 'drafts'), { recursive: true });
  fs.writeFileSync(path.join(storeDir, 'a.md'), 'alpha');
  fs.writeFileSync(path.join(storeDir, 'drafts', 'b.md'), 'beta');
  fs.writeFileSync(path.join(tmpDir, 'source.md'), 'new content');
  stderr = [];
  stdout = [];
  exitCodes = [];
  fetchedUrls = [];
  global.fetch = jest.fn(connectOnlyFetch);
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'error').mockImplementation((...a) => { stderr.push(a.join(' ')); });
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
  jest.spyOn(process, 'exit').mockImplementation((code) => {
    exitCodes.push(code);
    throw new Error(`exit:${code}`);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// [label, args (the source file is filled in per test), the verb named in the
// message, whether the message says the verb changes a store]
const CASES = [
  ['write', (src) => ['write', STORE_ID, 'probe.md', src], 'write', true],
  ['write --force', (src) => ['write', '--force', STORE_ID, 'a.md', src], 'write', true],
  ['write --base64', (src) => ['write', '--base64', STORE_ID, 'probe.png', src], 'write', true],
  ['delete', () => ['delete', STORE_ID, 'a.md'], 'delete', true],
  ['mkdir', () => ['mkdir', STORE_ID, 'new/folder'], 'mkdir', true],
  ['move', () => ['move', STORE_ID, 'a.md', STORE_ID, 'moved.md'], 'move', true],
  ['move (case variant)', () => ['move', STORE_ID, 'a.md', STORE_ID, 'A.md'], 'move', true],
  ['copy', () => ['copy', STORE_ID, 'a.md', OTHER_ID, 'copy.md'], 'copy', true],
  ['copy --force onto itself', () => ['copy', '--force', STORE_ID, 'a.md', STORE_ID, 'a.md'], 'copy', true],
  ['copy --force onto a case variant', () => ['copy', '--force', STORE_ID, 'a.md', STORE_ID, 'A.md'], 'copy', true],
  ['link', () => ['link', STORE_ID, 'a.md', STORE_ID, 'linked.md'], 'link', true],
  ['rmdir', () => ['rmdir', STORE_ID, 'drafts'], 'rmdir', true],
  ['mvdir', () => ['mvdir', STORE_ID, 'drafts', 'archive'], 'mvdir', true],
  ['read --base64', () => ['read', '--base64', STORE_ID, 'a.md'], 'read --base64', false],
  ['scan', () => ['scan', STORE_ID], 'scan', false],
  ['reindex', () => ['reindex', STORE_ID], 'reindex', false],
  ['embed', () => ['embed', STORE_ID], 'embed', false],
  ['grep --semantic', () => ['grep', '--semantic', '--mount', STORE_ID, 'pricing'], 'grep --semantic', false],
];

describe('with no server answering', () => {
  it.each(CASES)('docs %s exits 6 with the message and changes nothing', async (_label, args, verb, changesStore) => {
    const before = snapshot(storeDir);

    await run(args(path.join(tmpDir, 'source.md')));

    // The stubbed exit throws, and docsCommand's catch-all then exits 1; only
    // the first code is the command's own.
    expect(exitCodes[0]).toBe(6);
    const why = changesStore
      ? 'changes a document store, and only the running server writes to stores.'
      : 'needs the running server.';
    expect(stderr[0]).toBe(`Cannot reach the Quilltap server at localhost:${closedPort}. 'docs ${verb}' ${why}`);
    expect(stderr[1]).toBe(MESSAGE_LINE_2);
    expect(stdout).toEqual([]);
    expect(fetchedUrls.length).toBe(1);
    expect(fetchedUrls[0]).toContain(`http://localhost:${closedPort}/api/v1/`);
    expect(snapshot(storeDir)).toEqual(before);
  });
});

describe('the offline write helpers are gone', () => {
  const PKG = path.join(__dirname, '..', '..');
  const GONE = [/function\s+directFsFileOp\b/, /function\s+requireServerForDb\b/, /function\s+fsAbsolute\b/];

  function cliSources() {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(abs);
        } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.generated.js')) {
          files.push(abs);
        }
      }
    };
    walk(path.join(PKG, 'bin'));
    walk(path.join(PKG, 'lib'));
    return files;
  }

  // Block and line comments out, so a note that names a removed helper is not
  // a match. String contents are left alone; none of these patterns is one.
  function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  }

  it('scans the CLI sources', () => {
    const files = cliSources();
    expect(files.some((f) => f.endsWith(path.join('lib', 'docs-commands.js')))).toBe(true);
  });

  it.each(GONE.map((re) => [re.source, re]))('no CLI source defines %s', (_label, re) => {
    const offenders = cliSources()
      .filter((f) => re.test(stripComments(fs.readFileSync(f, 'utf8'))))
      .map((f) => path.relative(PKG, f));
    expect(offenders).toEqual([]);
  });
});
