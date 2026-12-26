/**
 * `quilltap docs write --base64` and `docs delete` against the item route
 * (#396, #397).
 *
 * The server is a stubbed `fetch` that holds the test's instance (its status
 * endpoint matches the instance's lock, helpers/server-stub.js); the
 * mount-index database is a stub that knows one store. What is pinned:
 *   - DEST_EXISTS from the server is DEST_EXISTS, exit 7 (as the non-base64
 *     path's is);
 *   - `--force` is sent as `force: true`;
 *   - a bitmap the server transcoded (stored path differs, sha is of the
 *     stored bytes) is a success, not a "Checksum mismatch";
 *   - a sha mismatch at the path we asked for is still an error;
 *   - the multipart write (no `--base64`) judges a transcode the same way;
 *   - `copy` and `move` judge the server's checksums that way too (#1035);
 *   - a conversion the server reports (`converted`) is one even when the path
 *     did not change, and one it denies is not (#1097);
 *   - another spelling of the stored path (`./today.md`) is sent cleaned and is
 *     not a conversion (#1034);
 *   - `delete` on a path the server answers 404 for is a no-op, not a failure.
 * Overwriting (`--force`) and deleting are destructive (spec 4.17 CLI surface
 * §5.5), so those lines carry --write; guards.test.js covers them without it.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MOUNT_ID = '11111111-2222-3333-4444-555555555555';

// The instance, a scratch folder set per test; the db-helpers mock reads it lazily.
let instanceRoot = '/nowhere';

jest.mock('../db-helpers', () => ({
  resolveDataDirAndPassphrase: () => ({
    root: instanceRoot,
    dataDir: require('path').join(instanceRoot, 'data'),
    passphrase: '',
    source: 'data-dir-flag',
  }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => 'pepper',
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: () => (/sqlite_master/.test(sql) ? { ok: 1 } : { id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database' }),
      all: () => (/FROM doc_mount_points/.test(sql)
        ? [{ id: '11111111-2222-3333-4444-555555555555', name: 'Lore', mountType: 'database' }]
        : []),
    }),
    close: () => {},
  }),
  findStore: jest.requireActual('../db-helpers').findStore,
  cliCore: jest.requireActual('../db-helpers').cliCore,
}));

const { invoke } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse } = require('./helpers/server-stub');

let tmpDir;
let stdout;
let stderr;
let exitCodes;

/** The server answers every request with `status` and `body`; returns the requests it got. */
function fetchStub(status, body) {
  const calls = [];
  global.fetch = fetchWithStatus(writeServerLock(instanceRoot), async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(status, body);
  });
  return calls;
}

async function run(args) {
  try {
    await invoke(['docs', ...args, '--port', '3999']);
    return null;
  } catch (e) {
    return e;
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-write-'));
  instanceRoot = path.join(tmpDir, 'instance');
  stdout = [];
  stderr = [];
  exitCodes = [];
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'error').mockImplementation((...a) => { stderr.push(a.join(' ')); });
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
  jest.spyOn(process, 'exit').mockImplementation((code) => { exitCodes.push(code); throw new Error(`exit:${code}`); });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete global.fetch;
});

describe('docs write --base64', () => {
  it('exits 7 (DEST_EXISTS) when the server refuses an existing destination', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    fetchStub(409, { error: 'Destination already exists: today.md. Use force to overwrite.', code: 'DEST_EXISTS' });
    const err = await run(['write', '--base64', MOUNT_ID, 'today.md', src]);
    expect(err).toMatchObject({ code: 'DEST_EXISTS', exitCode: 7 });
    expect(err.message).toContain('Destination already exists');
    expect(exitCodes).toEqual([]);
  });

  it('sends force: true with --force', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    const sha = crypto.createHash('sha256').update('new').digest('hex');
    const calls = fetchStub(200, { relativePath: 'today.md', sha256: sha, sizeBytes: 3 });
    await run(['write', '--base64', '--force', '--write', MOUNT_ID, 'today.md', src]);
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ encoding: 'base64', force: true });
  });

  it('--content sends the given text as the file (no file, no stdin)', async () => {
    const sha = crypto.createHash('sha256').update('Wind the chronometer.').digest('hex');
    const calls = fetchStub(200, { relativePath: 'todo.md', sha256: sha, sizeBytes: 21 });
    const err = await run(['write', '--base64', '--content', 'Wind the chronometer.', MOUNT_ID, 'todo.md']);
    expect(err).toBeNull();
    const body = JSON.parse(calls[0].init.body);
    expect(Buffer.from(body.content, 'base64').toString('utf8')).toBe('Wind the chronometer.');
  });

  it('a qtap:// address in the store\'s place, then a local file, still writes that file', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    const sha = crypto.createHash('sha256').update('new').digest('hex');
    const calls = fetchStub(200, { relativePath: 'today.md', sha256: sha, sizeBytes: 3 });
    const err = await run(['write', '--base64', `qtap://${MOUNT_ID}/today.md`, src]);
    expect(err).toBeNull();
    const body = JSON.parse(calls[0].init.body);
    expect(Buffer.from(body.content, 'base64').toString('utf8')).toBe('new');
  });

  it('a qtap:// address in the path\'s place is BAD_VALUE', async () => {
    const err = await run(['write', '--content', 'x', MOUNT_ID, `qtap://${MOUNT_ID}/today.md`]);
    expect(err).toMatchObject({ code: 'BAD_VALUE', exitCode: 2 });
  });

  it('--content and a file together is FLAG_CONFLICT', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    const err = await run(['write', '--content', 'x', MOUNT_ID, 'today.md', src]);
    expect(err).toMatchObject({ code: 'FLAG_CONFLICT', exitCode: 2 });
  });

  it('sends force: false without it', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    const sha = crypto.createHash('sha256').update('new').digest('hex');
    const calls = fetchStub(200, { relativePath: 'today.md', sha256: sha, sizeBytes: 3 });
    await run(['write', '--base64', MOUNT_ID, 'today.md', src]);
    expect(JSON.parse(calls[0].init.body).force).toBe(false);
  });

  it('treats a transcoded bitmap (stored path and sha differ) as a success', async () => {
    const src = path.join(tmpDir, 'pic.png');
    fs.writeFileSync(src, 'png-bytes');
    fetchStub(200, { relativePath: 'art/pic.webp', sha256: 'f'.repeat(64), sizeBytes: 5 });
    const err = await run(['write', '--base64', MOUNT_ID, 'art/pic.png', src]);
    expect(err).toBeNull();
    expect(stderr.join('\n')).not.toContain('Checksum mismatch');
    expect(stdout.join('\n')).toContain('art/pic.webp');
  });

  it('flags a transcode in --json output', async () => {
    const src = path.join(tmpDir, 'pic.png');
    fs.writeFileSync(src, 'png-bytes');
    fetchStub(200, { relativePath: 'pic.webp', sha256: 'f'.repeat(64), sizeBytes: 5 });
    // --json is global: the record is the handler's data (the envelope's `data`).
    const out = await invoke(['docs', 'write', '--base64', '--json', MOUNT_ID, 'pic.png', src, '--port', '3999']);
    expect(stdout).toEqual([]);
    expect(out.transcoded).toBe(true);
    expect(out.relativePath).toBe('pic.webp');
  });

  it('still fails a sha mismatch at the path it asked for', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    fetchStub(200, { relativePath: 'today.md', sha256: 'e'.repeat(64), sizeBytes: 3 });
    const err = await run(['write', '--base64', MOUNT_ID, 'today.md', src]);
    expect(err).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(err.message).toContain('Checksum mismatch');
  });
});

// The multipart (non --base64) write applies the same judgement, reading the
// stored path from `destPath`.
describe('docs write (multipart)', () => {
  it('treats a transcoded bitmap as a success, not a checksum mismatch', async () => {
    const src = path.join(tmpDir, 'pic.png');
    fs.writeFileSync(src, 'png-bytes');
    fetchStub(200, { destPath: 'art/pic.webp', sha256: 'f'.repeat(64), sizeBytes: 5 });
    const err = await run(['write', MOUNT_ID, 'art/pic.png', src]);
    expect(err).toBeNull();
    expect(exitCodes).toEqual([]);
    expect(stderr.join('\n')).not.toContain('Checksum mismatch');
    expect(stdout.join('\n')).toContain('art/pic.webp');
  });

  it('flags a transcode in --json output', async () => {
    const src = path.join(tmpDir, 'pic.png');
    fs.writeFileSync(src, 'png-bytes');
    fetchStub(200, { destPath: 'pic.webp', sha256: 'f'.repeat(64), sizeBytes: 5 });
    const out = await invoke(['docs', 'write', '--json', MOUNT_ID, 'pic.png', src, '--port', '3999']);
    expect(stdout).toEqual([]);
    expect(out.transcoded).toBe(true);
  });

  it('still fails a sha mismatch at the path it asked for', async () => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    fetchStub(200, { destPath: 'today.md', sha256: 'e'.repeat(64), sizeBytes: 3 });
    const err = await run(['write', MOUNT_ID, 'today.md', src]);
    expect(err).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(err.message).toContain('Checksum mismatch');
  });
});

// The server cleans a path before it files it, so `./today.md` is stored at
// `today.md`: the same path, not a conversion (#1034).
describe('docs write to a path in another spelling', () => {
  const ROUTES = [
    ['multipart', [], 'destPath', (call) => call.init.body.get('path')],
    ['--base64', ['--base64'], 'relativePath', (call) => decodeURIComponent(new URL(call.url).pathname.split('/files/')[1])],
  ];

  it.each(ROUTES)('%s: sends the cleaned path and does not report a conversion', async (_label, flags, field, sentPath) => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    const sha = crypto.createHash('sha256').update('new').digest('hex');
    const calls = fetchStub(200, { [field]: 'notes/today.md', sha256: sha, sizeBytes: 3 });
    const out = await invoke(['docs', 'write', '--json', ...flags, MOUNT_ID, './notes\\\\today.md', src, '--port', '3999']);
    expect(out.transcoded).toBe(false);
    expect(sentPath(calls[0])).toBe('notes/today.md');
  });

  it.each(ROUTES)('%s: a sha mismatch there is still an error', async (_label, flags, field) => {
    const src = path.join(tmpDir, 'draft.md');
    fs.writeFileSync(src, 'new');
    fetchStub(200, { [field]: 'today.md', sha256: 'e'.repeat(64), sizeBytes: 3 });
    const err = await run(['write', ...flags, MOUNT_ID, './today.md', src]);
    expect(err).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(err.message).toContain('Checksum mismatch');
  });

  it('a path that leaves the store is refused before anything is sent', async () => {
    const calls = fetchStub(200, {});
    const err = await run(['write', '--content', 'x', MOUNT_ID, 'notes/../../today.md']);
    expect(err).toMatchObject({ code: 'BAD_VALUE', exitCode: 2 });
    expect(err.message).toContain('Path traversal not allowed');
    expect(calls).toEqual([]);
  });
});

// A large lossless WebP is re-compressed under the name it came with, so only
// the server's `converted` tells that from a corrupted write (#1097).
describe('docs write of a picture converted under its own name', () => {
  const ROUTES = [['multipart', [], 'destPath'], ['--base64', ['--base64'], 'relativePath']];
  let src;

  beforeEach(() => {
    src = path.join(tmpDir, 'map.webp');
    fs.writeFileSync(src, 'lossless-bytes');
  });

  it.each(ROUTES)('%s: is a success, and says the store converted it', async (_label, flags, field) => {
    fetchStub(200, { [field]: 'art/map.webp', sha256: 'f'.repeat(64), sizeBytes: 5, converted: true });
    expect(await run(['write', ...flags, MOUNT_ID, 'art/map.webp', src])).toBeNull();
    expect(stdout.join('\n')).toContain('[stored as art/map.webp; the store converted it]');
  });

  it.each(ROUTES)('%s: --json says transcoded', async (_label, flags, field) => {
    fetchStub(200, { [field]: 'map.webp', sha256: 'f'.repeat(64), sizeBytes: 5, converted: true });
    const out = await invoke(['docs', 'write', '--json', ...flags, MOUNT_ID, 'map.webp', src, '--port', '3999']);
    expect(out.transcoded).toBe(true);
  });

  it.each(ROUTES)('%s: a different sha256 with no conversion reported is an error', async (_label, flags, field) => {
    for (const said of [{}, { converted: false }]) {
      fetchStub(200, { [field]: 'map.webp', sha256: 'f'.repeat(64), sizeBytes: 5, ...said });
      const err = await run(['write', ...flags, MOUNT_ID, 'map.webp', src]);
      expect(err).toMatchObject({ code: 'ERROR', exitCode: 1 });
      expect(err.message).toContain('Checksum mismatch');
    }
  });

  it.each(ROUTES)('%s: an unconverted one gets no note', async (_label, flags, field) => {
    const sha = crypto.createHash('sha256').update('lossless-bytes').digest('hex');
    fetchStub(200, { [field]: 'map.webp', sha256: sha, sizeBytes: 14, converted: false });
    expect(await run(['write', ...flags, MOUNT_ID, 'map.webp', src])).toBeNull();
    expect(stdout.join('\n')).not.toContain('converted');
  });
});

describe.each(['copy', 'move'])('docs %s, the checksums the server reports', (verb) => {
  const answer = (destPath, destSha256) => ({
    strategy: 'byte-copy', sourcePath: 'photo.png', destPath, sourceSha256: 'a'.repeat(64), destSha256, sizeBytes: 5,
  });

  it('a picture the store converted is a success, and the stored name is printed', async () => {
    fetchStub(200, answer('art/photo.webp', 'f'.repeat(64)));
    expect(await run([verb, MOUNT_ID, 'photo.png', MOUNT_ID, 'art/photo.png'])).toBeNull();
    expect(stdout.join('\n')).toContain('[stored as art/photo.webp; the store converted it]');
  });

  it('a mismatch at the path asked for is still an error, however it is spelled', async () => {
    fetchStub(200, answer('art/photo.png', 'f'.repeat(64)));
    const err = await run([verb, MOUNT_ID, 'photo.png', MOUNT_ID, './art//photo.png']);
    expect(err).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(err.message).toContain('Checksum mismatch');
  });

  it('a conversion the server reports at the same path is a success, with the note (#1097)', async () => {
    fetchStub(200, { ...answer('map.webp', 'f'.repeat(64)), converted: true });
    expect(await run([verb, MOUNT_ID, 'map.webp', MOUNT_ID, 'map.webp'])).toBeNull();
    expect(stdout.join('\n')).toContain('[stored as map.webp; the store converted it]');
  });

  it('a mismatch the server says is no conversion is an error', async () => {
    fetchStub(200, { ...answer('map.webp', 'f'.repeat(64)), converted: false });
    expect(await run([verb, MOUNT_ID, 'map.webp', MOUNT_ID, 'map.webp'])).toMatchObject({ code: 'ERROR', exitCode: 1 });
  });

  it('an unconverted file says nothing about a conversion', async () => {
    fetchStub(200, answer('today.md', 'a'.repeat(64)));
    expect(await run([verb, MOUNT_ID, 'photo.png', MOUNT_ID, './today.md'])).toBeNull();
    expect(stdout.join('\n')).not.toContain('converted');
  });
});

describe('docs delete', () => {
  it('treats the server\'s 404 as the no-op it has always been', async () => {
    fetchStub(404, { error: 'File not found' });
    const err = await run(['delete', MOUNT_ID, 'gone.md', '--write']);
    expect(err).toBeNull();
    expect(stdout.join('\n')).toContain('did not exist');
  });

  it('still fails on other errors', async () => {
    fetchStub(500, { error: 'boom' });
    const err = await run(['delete', MOUNT_ID, 'a.md', '--write']);
    // A server's 5xx is SERVER_ERROR, exit 1.
    expect(err).toMatchObject({ code: 'SERVER_ERROR', exitCode: 1 });
  });
});
