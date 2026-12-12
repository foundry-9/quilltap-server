/**
 * The server download stays on https (spec 4.17 CLI surface, §6 Phase 9).
 *
 * `downloadFile` fetches the first URL and every redirect hop over `https:`
 * only. A first URL or a redirect target with any other scheme is refused
 * with an error that names the host it pointed at (not the whole URL), no
 * file is left behind, and `ensureStandalone` does not retry it.
 *
 * The request layer is stubbed: `https.get` answers from a table of canned
 * responses, and `http.get` fails the test if it is ever called.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/** url -> { status, headers, body } */
let mockResponses;
let mockRequested;

jest.mock('https', () => ({
  get: (url, opts, cb) => {
    const { EventEmitter: Emitter } = require('events');
    const { Readable: Stream } = require('stream');
    mockRequested.push(String(url));
    const request = new Emitter();
    request.setTimeout = () => request;
    request.destroy = () => request;
    const canned = mockResponses[String(url)];
    process.nextTick(() => {
      if (!canned) {
        request.emit('error', new Error(`no canned response for ${url}`));
        return;
      }
      const response = Stream.from(canned.body ? [Buffer.from(canned.body)] : []);
      response.statusCode = canned.status;
      response.statusMessage = canned.status === 200 ? 'OK' : 'Found';
      response.headers = canned.headers || {};
      response.setTimeout = () => response;
      cb(response);
    });
    return request;
  },
}));

jest.mock('http', () => ({
  ...jest.requireActual('http'),
  get: () => { throw new Error('http.get was called: the download left https'); },
}));

const { downloadFile, ensureStandalone, getDownloadUrl } = require('../download-manager');

let tmp;

beforeEach(() => {
  mockResponses = {};
  mockRequested = [];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-download-https-'));
  jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('downloadFile stays on https', () => {
  it('follows an https -> https redirect', async () => {
    mockResponses['https://release.test/file'] = { status: 302, headers: { location: 'https://objects.test/blob?sig=abc' } };
    mockResponses['https://objects.test/blob?sig=abc'] = { status: 200, headers: { 'content-length': '5' }, body: 'hello' };
    const dest = path.join(tmp, 'out');
    await downloadFile('https://release.test/file', dest, { inactivityMs: 2000 });
    expect(fs.readFileSync(dest, 'utf8')).toBe('hello');
    expect(mockRequested).toEqual(['https://release.test/file', 'https://objects.test/blob?sig=abc']);
  });

  it('follows a relative redirect, which keeps the scheme', async () => {
    mockResponses['https://release.test/file'] = { status: 302, headers: { location: '/moved' } };
    mockResponses['https://release.test/moved'] = { status: 200, headers: {}, body: 'moved' };
    const dest = path.join(tmp, 'out');
    await downloadFile('https://release.test/file', dest, { inactivityMs: 2000 });
    expect(fs.readFileSync(dest, 'utf8')).toBe('moved');
  });

  it('refuses an https -> http redirect, naming the host, and leaves no file', async () => {
    mockResponses['https://release.test/file'] = { status: 302, headers: { location: 'http://plain.test/blob?sig=secret-token' } };
    const dest = path.join(tmp, 'out');
    const err = await downloadFile('https://release.test/file', dest, { inactivityMs: 2000 }).then(
      () => { throw new Error('the download should have been refused'); },
      (e) => e,
    );
    expect(err.message).toContain('plain.test');
    expect(err.message).toMatch(/https/);
    expect(err.message).not.toContain('secret-token');
    expect(err.code).toBe('QUILLTAP_DOWNLOAD_NOT_HTTPS');
    expect(mockRequested).toEqual(['https://release.test/file']);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it.each([
    ['http', 'http://plain.test/file.tar.gz?sig=secret-token'],
    ['ftp', 'ftp://plain.test/file.tar.gz'],
    ['file', 'file:///etc/hosts'],
  ])('refuses a first URL on %s, requesting nothing', async (scheme, url) => {
    const dest = path.join(tmp, 'out');
    const err = await downloadFile(url, dest, { inactivityMs: 2000 }).then(
      () => { throw new Error('the download should have been refused'); },
      (e) => e,
    );
    expect(err.code).toBe('QUILLTAP_DOWNLOAD_NOT_HTTPS');
    expect(err.message).not.toContain('secret-token');
    expect(mockRequested).toEqual([]);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });
});

describe('ensureStandalone', () => {
  it('does not retry a download refused for leaving https, and leaves nothing in the cache', async () => {
    const version = '0.0.0-https-test';
    mockResponses[getDownloadUrl(version)] = { status: 302, headers: { location: 'http://plain.test/quilltap.tar.gz' } };
    const cacheDir = path.join(tmp, 'cache');
    await expect(ensureStandalone(version, cacheDir, { force: true, inactivityMs: 200 }))
      .rejects.toThrow(/plain\.test/);
    // One request: no second or third attempt.
    expect(mockRequested).toEqual([getDownloadUrl(version)]);
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  });
});
