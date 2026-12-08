/**
 * `quilltap db <verb> --help` prints that verb's usage and runs nothing (#489).
 *
 * Before this, `--help` after a verb was just another flag: `db chats --help`
 * printed 50 chats, `db optimize --help` took the instance lock and VACUUMed
 * every database, and `db backup --help` wrote a snapshot.
 *
 * The database openers and the lock are mocked, so a verb that runs is seen
 * calling them; the data directory holds a file for each database, so a verb
 * that runs does not skip them as missing.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  openEncryptedDb: jest.fn(() => { throw new Error('OPENED'); }),
  openMainDb: jest.fn(() => { throw new Error('OPENED'); }),
  openLlmLogsDb: jest.fn(() => { throw new Error('OPENED'); }),
  openMountIndexDb: jest.fn(() => { throw new Error('OPENED'); }),
}));
jest.mock('../lock-helpers', () => ({
  ...jest.requireActual('../lock-helpers'),
  acquireWriteLock: jest.fn(),
  releaseWriteLock: jest.fn(),
}));

const dbHelpers = require('../db-helpers');
const lockHelpers = require('../lock-helpers');
const { run } = require('../cli/dispatch');
const { loadCatalogue } = require('../cli/catalogue');

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');

/** Every db verb in the catalogue, as its words after "db". */
const DB_VERBS = loadCatalogue().entries
  .filter((e) => e.name.startsWith('db '))
  .map((e) => e.name.slice(3));

let dataDir;
let stdout;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-verb-help-'));
  for (const f of ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db']) {
    fs.writeFileSync(path.join(dataDir, f), '');
  }
  stdout = [];
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'table').mockImplementation(() => { stdout.push('<table>'); });
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe.each(['--help', '-h'])('db <verb> %s', (flag) => {
  it.each(DB_VERBS)('%s prints its usage and opens nothing', async (verb) => {
    expect(await run(['db', ...verb.split(' '), flag, '--data-dir', dataDir])).toBe(0);

    const text = stdout.join('\n');
    expect(text).toContain(`quilltap db ${verb}`);
    expect(text).toMatch(/Usage:/);
    expect(dbHelpers.openEncryptedDb).not.toHaveBeenCalled();
    expect(dbHelpers.openMainDb).not.toHaveBeenCalled();
    expect(lockHelpers.acquireWriteLock).not.toHaveBeenCalled();
  });
});

describe('the writers stay untouched', () => {
  it('optimize --help takes no lock and opens no database', async () => {
    await run(['db', 'optimize', '--help', '--data-dir', dataDir]);
    expect(lockHelpers.acquireWriteLock).not.toHaveBeenCalled();
    expect(dbHelpers.openEncryptedDb).not.toHaveBeenCalled();
    expect(dbHelpers.openMainDb).not.toHaveBeenCalled();
    expect(dbHelpers.openLlmLogsDb).not.toHaveBeenCalled();
    expect(dbHelpers.openMountIndexDb).not.toHaveBeenCalled();
  });

  it('backup --help writes no snapshot and opens no database', async () => {
    await run(['db', 'backup', 'main', '--help', '--data-dir', dataDir]);
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(false);
    expect(dbHelpers.openEncryptedDb).not.toHaveBeenCalled();
    expect(dbHelpers.openMainDb).not.toHaveBeenCalled();
  });

  it('help wins wherever it sits on the line', async () => {
    // The old spelling's help is its new command's.
    await run(['db', 'characters', 'archive', 'Lorian', '--write', '--help', '--data-dir', dataDir]);
    expect(stdout.join('\n')).toContain('quilltap characters archive');
  });
});

describe('through the binary', () => {
  it('db optimize --help exits 0 with usage, before any key or lock is touched', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-verb-help-bin-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      // A key file that cannot be read: a verb that ran would fail on it.
      fs.writeFileSync(path.join(root, 'data', 'quilltap.dbkey'), 'not a key file');
      const out = execFileSync(process.execPath, [BIN, 'db', 'optimize', '--help', '--data-dir', root], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      expect(out).toContain('quilltap db optimize');
      expect(fs.existsSync(path.join(root, 'data', 'quilltap.lock'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
