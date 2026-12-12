/**
 * `quilltap stores embed <store> --wait` waits until each job ends (#642).
 *
 * A background job ends COMPLETED or DEAD (out of attempts). FAILED means an
 * attempt failed and a retry is scheduled. The wait used to stop on FAILED,
 * so a job the server was about to retry was counted failed, and it never
 * stopped on DEAD, so a job out of attempts was polled for ever.
 *
 * The server is a stand-in (helpers/server-stub.js) that answers the embed
 * action and then each job's polls from a script of statuses.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const STORE_ID = '11111111-2222-3333-4444-555555555555';

let root;

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({
    root, dataDir: path.join(root, 'data'), passphrase: '', instanceName: null, source: 'data-dir-flag',
  }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => null,
  openMountIndexDb: () => ({
    prepare: (sql) => ({
      get: () => (/sqlite_master/.test(sql)
        ? { ok: 1 }
        : { id: STORE_ID, name: 'Notes', mountType: 'database', basePath: null }),
      all: () => (/FROM doc_mount_points/.test(sql)
        ? [{ id: STORE_ID, name: 'Notes', mountType: 'database', basePath: null }]
        : []),
    }),
    close: () => {},
  }),
}));

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse } = require('./helpers/server-stub');

let savedFetch;
let timeoutSpy;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-embed-wait-'));
  savedFetch = global.fetch;
  // The wait sleeps between polls; run the sleeps at once, leave every other timer alone.
  const realSetTimeout = global.setTimeout;
  timeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms, ...args) => (
    ms === 1500 ? realSetTimeout(fn, 0, ...args) : realSetTimeout(fn, ms, ...args)
  ));
});

afterEach(() => {
  timeoutSpy.mockRestore();
  global.fetch = savedFetch;
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * The server: the embed action queues one job per entry of `scripts`
 * (job id → the statuses its polls answer in turn; the last repeats).
 */
function serverWith(scripts) {
  const polls = {};
  const fetchMock = fetchWithStatus(writeServerLock(root), async (url, init) => {
    const u = new URL(String(url));
    if (init && init.method === 'POST' && u.searchParams.get('action') === 'embed') {
      return jsonResponse(200, {
        queued: Object.keys(scripts).length,
        skipped: 0,
        jobs: Object.keys(scripts).map((id) => ({ id, status: 'PENDING' })),
      });
    }
    const m = u.pathname.match(/^\/api\/v1\/system\/jobs\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const script = scripts[id];
      const n = polls[id] = (polls[id] || 0) + 1;
      // A wait that never ends is stopped here, so the test fails rather than hangs.
      if (n > 20) return jsonResponse(500, { error: 'polled too often' });
      const status = script[Math.min(n, script.length) - 1];
      return jsonResponse(200, { job: { id, type: 'EMBEDDING_GENERATE', status } });
    }
    return jsonResponse(404, { error: 'Not found' });
  });
  return { fetchMock, polls };
}

function embedWait() {
  return runLine(['stores', 'embed', 'Notes', '--wait', '--json', '--data-dir', root, '--port', '3999']);
}

describe('stores embed --wait', () => {
  it('keeps waiting through a retry (FAILED) and counts the job completed', async () => {
    const { fetchMock, polls } = serverWith({ 'job-1': ['PROCESSING', 'FAILED', 'PROCESSING', 'COMPLETED'] });
    global.fetch = fetchMock;
    const r = await embedWait();
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ waited: true, completed: 1, failed: 0 });
    expect(polls['job-1']).toBe(4);
  });

  it('ends the wait on a job out of attempts (DEAD) and counts it failed', async () => {
    const { fetchMock, polls } = serverWith({
      'job-1': ['PROCESSING', 'COMPLETED'],
      'job-2': ['PROCESSING', 'FAILED', 'DEAD'],
    });
    global.fetch = fetchMock;
    const r = await embedWait();
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe('ERROR');
    expect(r.json.error.message).toBe('1 of 2 embedding jobs did not complete.');
    expect(r.json.error.details).toMatchObject({ waited: true, completed: 1, failed: 1 });
    expect(polls).toEqual({ 'job-1': 2, 'job-2': 3 });
  });
});
