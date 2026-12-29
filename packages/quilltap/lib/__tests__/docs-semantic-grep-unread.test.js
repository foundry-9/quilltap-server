/**
 * `quilltap stores grep --semantic` says what the server could not search: a
 * store with a damaged row, or the characters' vaults when the archived ones
 * cannot be told apart. "(no matches)" alone would say that nothing is there.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let mockInstanceRoot = '/nowhere';
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({
    root: mockInstanceRoot, dataDir: require('path').join(mockInstanceRoot, 'data'), passphrase: '', source: 'data-dir-flag',
  }),
  printDefaultInstanceHint: () => {},
}));

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse } = require('./helpers/server-stub');

const HIT = { score: 0.9, mountPointName: 'Notes', relativePath: 'tide.md', headingContext: null, content: 'High at six.' };
const realFetch = global.fetch;

beforeEach(() => { mockInstanceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-grep-')); });
afterEach(() => {
  global.fetch = realFetch;
  fs.rmSync(mockInstanceRoot, { recursive: true, force: true });
});

function grep(answer, ...flags) {
  global.fetch = fetchWithStatus(writeServerLock(mockInstanceRoot), async () => jsonResponse(200, { results: [], count: 0, query: 'tide', ...answer }));
  return runLine(['stores', 'grep', '--semantic', 'tide', '--port', '3999', ...flags]);
}

it('says nothing more when everything was searched', async () => {
  const { code, stdout, stderr } = await grep({});
  expect({ code, stdout: stdout.trim() }).toEqual({ code: 0, stdout: '(no matches)' });
  expect(stderr).not.toMatch(/Warning/);
});

it('warns beside no matches, and beside some', async () => {
  const none = await grep({ unreadStores: 2 });
  expect(none.stdout).toContain('(no matches)');
  expect(none.stderr).toContain('2 document stores could not be read and were not searched.');
  const some = await grep({ results: [HIT], count: 1, unreadStores: 1, vaultsUnread: true });
  expect(some.stdout).toContain('Notes:tide.md');
  expect(some.stderr).toContain('1 document store could not be read and was not searched.');
  expect(some.stderr).toMatch(/no character vault was searched/i);
  expect(some.code).toBe(0);
});

it('has the warnings and the fields in the JSON answer', async () => {
  const { json } = await grep({ vaultsUnread: true }, '--json');
  expect(json.data).toMatchObject({ vaultsUnread: true });
  expect(json.warnings).toEqual([expect.objectContaining({ code: 'STORES_NOT_SEARCHED' })]);
});
