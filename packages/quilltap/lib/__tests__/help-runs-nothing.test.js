/**
 * `--help` on any command prints that command's help, generated from the
 * catalogue, and runs nothing (#489): no command module is loaded, no
 * instance resolved, no lock read, no database opened, no server called.
 * `quilltap help <command>` prints the same text.
 *
 * Every command module the catalogue names is replaced by a stand-in that
 * records being loaded, and the instance, lock, database and driver doors
 * throw, so anything that ran would be seen.
 *
 * @jest-environment node
 */

'use strict';

const { loadCatalogue } = require('../cli/catalogue');

const ENTRIES = loadCatalogue().entries;
const loaded = [];

// The command modules (lib/cli/help.js renders the help itself, so it stays).
const MODULES = [...new Set(ENTRIES.filter((e) => e.handler).map((e) => e.handler[0]))]
  .filter((m) => m !== 'cli/help');
for (const name of MODULES) {
  jest.doMock(`../${name}`, () => {
    loaded.push(name);
    return { handlers: {} };
  });
}

const refuse = (what) => jest.fn(() => { throw new Error(`RAN: ${what}`); });
jest.doMock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: refuse('resolveDataDirAndPassphrase'),
  loadDbKey: refuse('loadDbKey'),
  openEncryptedDb: refuse('openEncryptedDb'),
  openMainDb: refuse('openMainDb'),
  openLlmLogsDb: refuse('openLlmLogsDb'),
  openMountIndexDb: refuse('openMountIndexDb'),
}));
jest.doMock('../lock-helpers', () => ({
  ...jest.requireActual('../lock-helpers'),
  readLockRecord: refuse('readLockRecord'),
  getLockStatus: refuse('getLockStatus'),
  acquireWriteLock: refuse('acquireWriteLock'),
}));
jest.doMock('../native-modules', () => ({
  ...jest.requireActual('../native-modules'),
  ensureDatabaseNativeModule: refuse('ensureDatabaseNativeModule'),
}));

const { run } = require('../cli/dispatch');
const dbHelpers = require('../db-helpers');
const lockHelpers = require('../lock-helpers');
const nativeModules = require('../native-modules');

let out;
let err;

beforeEach(() => {
  out = '';
  err = '';
  loaded.length = 0;
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
  jest.spyOn(console, 'log').mockImplementation((...a) => { out += `${a.join(' ')}\n`; });
  jest.spyOn(console, 'error').mockImplementation((...a) => { err += `${a.join(' ')}\n`; });
  global.fetch = refuse('fetch');
});

afterEach(() => {
  jest.restoreAllMocks();
  delete global.fetch;
});

function nothingRan() {
  expect(loaded).toEqual([]);
  expect(err).toBe('');
  for (const fn of [
    dbHelpers.resolveDataDirAndPassphrase, dbHelpers.loadDbKey, dbHelpers.openEncryptedDb,
    dbHelpers.openMainDb, dbHelpers.openLlmLogsDb, dbHelpers.openMountIndexDb,
    lockHelpers.readLockRecord, lockHelpers.getLockStatus, lockHelpers.acquireWriteLock,
    nativeModules.ensureDatabaseNativeModule, global.fetch,
  ]) {
    expect(fn).not.toHaveBeenCalled();
  }
}

const NAMES = ENTRIES.map((e) => e.name);

describe.each(['--help', '-h'])('<command> %s', (flag) => {
  it.each(NAMES)('%s prints its help and runs nothing', async (name) => {
    const words = name.split(' ');
    // A flag of the command's own sits on the line too: help wins.
    const own = (ENTRIES.find((e) => e.name === name).flags || [])[0];
    const extra = own ? [`--${own.name}`, ...(own.type === 'boolean' ? [] : ['1'])] : [];
    expect(await run([...words, ...extra, flag, '--instance', 'Sandbox'])).toBe(0);
    expect(out).toContain(`quilltap ${name}`);
    expect(out).toMatch(/^Usage: /);
    nothingRan();
  });
});

describe('quilltap help <command>', () => {
  it.each(NAMES.filter((n) => n !== 'help'))('%s: the same text as --help', async (name) => {
    const words = name.split(' ');
    expect(await run(['help', ...words])).toBe(0);
    const viaHelp = out;
    out = '';
    expect(await run([...words, '--help'])).toBe(0);
    expect(viaHelp).toBe(out);
    nothingRan();
  });

  it('quilltap help and quilltap --help print the top-level help', async () => {
    expect(await run(['help'])).toBe(0);
    const viaHelp = out;
    out = '';
    expect(await run(['--help'])).toBe(0);
    expect(viaHelp).toBe(out);
    expect(out).toMatch(/^Quilltap - self-hosted AI workspace/);
  });

  it('an unknown command is a usage error', async () => {
    expect(await run(['help', 'nonesuch'])).toBe(2);
    expect(err).toMatch(/nonesuch/);
  });
});
