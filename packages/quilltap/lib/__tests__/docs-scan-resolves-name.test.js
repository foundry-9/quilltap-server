/**
 * `quilltap docs scan <mount>` takes a store name, as every other `docs` verb
 * does (#500).
 *
 * `handleScan` sent the raw argument to the server as the store id, and the
 * server looks stores up by id only, so `docs scan "My Notes"` was answered
 * "Mount point not found". It now resolves the argument against the instance's
 * mount index first, and sends the store's id. With no server answering it
 * still stops with exit 6 (docs-writes-need-server.test.js).
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const STORE_ID = '11111111-2222-3333-4444-555555555555';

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
  loadDbKey: async () => null,
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: (arg) => {
        if (/sqlite_master/.test(sql)) return { ok: 1 };
        return arg === STORE_ID ? { id: STORE_ID, name: 'My Notes', mountType: 'filesystem' } : undefined;
      },
      all: () => (/FROM doc_mount_points/.test(sql)
        ? [{ id: STORE_ID, name: 'My Notes', mountType: 'filesystem' }]
        : []),
    }),
    close: () => {},
  }),
  findStore: jest.requireActual('../db-helpers').findStore,
  cliCore: jest.requireActual('../db-helpers').cliCore,
}));

const { invoke } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse, isStatusUrl } = require('./helpers/server-stub');

let fetchedUrls;
let stderr;

beforeEach(() => {
  fetchedUrls = [];
  stderr = [];
  instanceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-scan-'));
  // The server holding the instance; every request (the identity check too) is noted.
  const answer = fetchWithStatus(writeServerLock(instanceRoot), async () => jsonResponse(200, { data: { scanResult: { filesScanned: 1 } } }));
  global.fetch = jest.fn(async (url, init) => {
    fetchedUrls.push(String(url));
    return answer(url, init);
  });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation((...a) => { stderr.push(a.join(' ')); });
  jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
  jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(instanceRoot, { recursive: true, force: true });
});

describe('docs scan', () => {
  it.each([['My Notes'], ['my notes'], [STORE_ID], ['qtap://My Notes/']])(
    'scan %p sends the store id',
    async (spec) => {
      await invoke(['docs', 'scan', spec, '--port', '3999']);
      expect(fetchedUrls.filter((u) => !isStatusUrl(u))).toEqual([
        `http://localhost:3999/api/v1/mount-points/${STORE_ID}?action=scan`,
      ]);
    }
  );

  it('an unknown store is refused before any request is sent', async () => {
    // An unknown store is NOT_FOUND (exit 3).
    const err = await invoke(['docs', 'scan', 'Nonesuch', '--port', '3999']).then(() => null, (e) => e);
    expect(err).toMatchObject({ code: 'NOT_FOUND', exitCode: 3 });
    expect(fetchedUrls).toEqual([]);
    expect(err.message).toContain('Nonesuch');
  });
});
