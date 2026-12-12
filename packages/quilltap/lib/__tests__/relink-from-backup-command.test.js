/**
 * `quilltap maintenance relink-from-backup <backup>`: the thin client of
 * `POST /api/v1/files?action=relink-from-backup`.
 *
 * The server is a stand-in (helpers/server-stub.js). The checks: the backup
 * named on the line reaches the body; without --write the server is asked
 * for a rehearsal only and the command needs --write; --dry-run answers the
 * rehearsal; --write applies at once; a rehearsal with nothing to match
 * changes nothing and exits 0.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let root;

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({
    root, dataDir: path.join(root, 'data'), passphrase: '', instanceName: null, source: 'data-dir-flag',
  }),
  printDefaultInstanceHint: () => {},
}));

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse } = require('./helpers/server-stub');

const BACKUP = 'quilltap-2026-04-01T120000.db';

let savedFetch;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-relink-'));
  savedFetch = global.fetch;
});

afterEach(() => {
  global.fetch = savedFetch;
  fs.rmSync(root, { recursive: true, force: true });
});

function report(dryRun, matched) {
  return {
    backup: BACKUP,
    dryRun,
    backupRows: 10,
    goneRows: 4,
    referenced: 3,
    matched,
    unmatched: 3 - matched,
    matches: [],
    unmatchedIds: [],
    aliasesWritten: dryRun ? 0 : matched,
    referencesRewritten: dryRun ? 0 : matched,
    holders: [],
    storeHeld: null,
  };
}

/** A server whose relink answers `matched` matches; records each request body. */
function serverWith(matched) {
  const bodies = [];
  global.fetch = fetchWithStatus(writeServerLock(root), async (url, init) => {
    const u = new URL(String(url));
    if (init && init.method === 'POST' && u.pathname === '/api/v1/files' && u.searchParams.get('action') === 'relink-from-backup') {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return jsonResponse(200, { data: report(body.dryRun, matched) });
    }
    return jsonResponse(404, { error: 'Not found' });
  });
  return bodies;
}

function relink(...flags) {
  return runLine(['maintenance', 'relink-from-backup', BACKUP, ...flags, '--json', '--no-input', '--data-dir', root, '--port', '3999']);
}

describe('maintenance relink-from-backup', () => {
  it('needs --write: it asks only for a rehearsal of the named backup', async () => {
    const bodies = serverWith(2);
    const r = await relink();
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('WRITE_REQUIRED');
    expect(bodies).toEqual([{ backup: BACKUP, dryRun: true }]);
  });

  it('--dry-run answers the rehearsal', async () => {
    const bodies = serverWith(2);
    const r = await relink('--dry-run');
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ dryRun: true, matched: 2 });
    expect(bodies).toEqual([{ backup: BACKUP, dryRun: true }]);
  });

  it('--write applies without a rehearsal', async () => {
    const bodies = serverWith(2);
    const r = await relink('--write');
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ dryRun: false, aliasesWritten: 2, referencesRewritten: 2 });
    expect(bodies).toEqual([{ backup: BACKUP, dryRun: false }]);
  });

  it('changes nothing and exits 0 when nothing matches', async () => {
    const bodies = serverWith(0);
    const r = await relink();
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ dryRun: true, matched: 0 });
    expect(bodies).toHaveLength(1);
  });
});
