/**
 * A first-run download that stalls fails and is retried instead of hanging
 * `quilltap` for ever (#498).
 *
 * `downloadFile` set no timeout, so a connection that was accepted and then
 * went quiet never raised an error and the retry loop never ran. It also
 * followed redirects without limit and drew its progress bar into pipes and
 * service logs.
 *
 * The release host is a local server here: the `https` module is replaced by
 * one that sends every request to it over plain HTTP.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

let mockTargetPort = 0;

jest.mock('https', () => {
  const realHttp = jest.requireActual('http');
  return {
    get: (url, opts, cb) => {
      const u = new URL(url);
      return realHttp.get(`http://127.0.0.1:${mockTargetPort}${u.pathname}${u.search}`, opts, cb);
    },
  };
});

const { downloadFile, ensureStandalone } = require('../download-manager');

let server;
let sockets;
let requests;
let tmp;
let written;

/** Start a server whose every request is answered by `handler`. */
function serve(handler) {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      requests.push(req.url);
      handler(req, res);
    });
    server.on('connection', (s) => sockets.push(s));
    server.listen(0, '127.0.0.1', () => {
      mockTargetPort = server.address().port;
      // downloadFile asks for https only; the stand-in above carries it here.
      resolve('https://release.test');
    });
  });
}

beforeEach(() => {
  sockets = [];
  requests = [];
  written = [];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-download-stall-'));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { written.push(String(s)); return true; });
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const s of sockets) s.destroy();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('downloadFile', () => {
  it('fails when the server accepts the connection and sends nothing', async () => {
    const base = await serve(() => { /* never answer */ });
    const started = Date.now();
    await expect(downloadFile(`${base}/stall.tar.gz`, path.join(tmp, 'out'), { inactivityMs: 300 }))
      .rejects.toThrow(/no data/i);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fs.existsSync(path.join(tmp, 'out'))).toBe(false);
  });

  it('fails when the body stops arriving part-way', async () => {
    const base = await serve((req, res) => {
      res.writeHead(200, { 'Content-Length': '1000' });
      res.write(Buffer.alloc(100));
    });
    await expect(downloadFile(`${base}/half.tar.gz`, path.join(tmp, 'out'), { inactivityMs: 300 }))
      .rejects.toThrow(/no data/i);
    expect(fs.existsSync(path.join(tmp, 'out'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'out.tmp'))).toBe(false);
  });

  it('follows at most 5 redirects', async () => {
    const base = await serve((req, res) => {
      res.writeHead(302, { Location: `/hop${requests.length}` });
      res.end();
    });
    await expect(downloadFile(`${base}/start`, path.join(tmp, 'out'), { inactivityMs: 2000 }))
      .rejects.toThrow(/redirect/i);
    expect(requests.length).toBe(6);
  });

  it('follows a redirect to the file', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/file' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Length': '5' });
      res.end('hello');
    });
    await downloadFile(`${base}/start`, path.join(tmp, 'out'), { inactivityMs: 2000 });
    expect(fs.readFileSync(path.join(tmp, 'out'), 'utf8')).toBe('hello');
  });

  // The bar is drawn on stderr (spec 4.17 CLI surface, §5.4: progress goes to
  // stderr, and only on a terminal).
  it('draws no progress bar when stderr is not a terminal', async () => {
    const base = await serve((req, res) => {
      res.writeHead(200, { 'Content-Length': '4096' });
      res.end(Buffer.alloc(4096));
    });
    const wasTTY = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
    Object.defineProperty(process.stderr, 'isTTY', { value: false, configurable: true });
    jest.spyOn(process.stderr, 'write').mockImplementation((s) => { written.push(String(s)); return true; });
    try {
      await downloadFile(`${base}/file`, path.join(tmp, 'out'), { inactivityMs: 2000 });
    } finally {
      if (wasTTY) Object.defineProperty(process.stderr, 'isTTY', wasTTY);
      else delete process.stderr.isTTY;
    }
    expect(written.some((s) => s.includes('\r'))).toBe(false);
  });

  it('draws the progress bar on stderr, never stdout, when stderr is a terminal', async () => {
    const base = await serve((req, res) => {
      res.writeHead(200, { 'Content-Length': '4096' });
      res.end(Buffer.alloc(4096));
    });
    const errWritten = [];
    const wasTTY = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
    jest.spyOn(process.stderr, 'write').mockImplementation((s) => { errWritten.push(String(s)); return true; });
    try {
      await downloadFile(`${base}/file`, path.join(tmp, 'out'), { inactivityMs: 2000 });
    } finally {
      if (wasTTY) Object.defineProperty(process.stderr, 'isTTY', wasTTY);
      else delete process.stderr.isTTY;
    }
    expect(errWritten.some((s) => s.includes('\r'))).toBe(true);
    expect(written.some((s) => s.includes('\r'))).toBe(false);
  });
});

describe('ensureStandalone', () => {
  it('retries a stalled download and gives up after the last attempt', async () => {
    await serve(() => { /* never answer */ });
    const cacheDir = path.join(tmp, 'cache');
    await expect(
      ensureStandalone('0.0.0-stall-test', cacheDir, { force: true, inactivityMs: 200 })
    ).rejects.toThrow(/Failed to download/);
    expect(requests.length).toBe(3);
    // No version folder, and no partial download or extract left in the root.
    expect(fs.existsSync(path.join(cacheDir, '0.0.0-stall-test'))).toBe(false);
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  }, 20000);
});
