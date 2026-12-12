/**
 * @jest-environment node
 *
 * `quilltap instances restore-key`: the paths that end in a failure, called
 * in-process so a step can be made to fail (#562 and #563,
 * refactor-4-17-instance-core.md §6 Phase 11).
 *
 * - When the read-back check fails, the previous key file is put back from
 *   its backup through the key file's atomic write (the same one the rebuild
 *   used), not copied over the key file in place.
 * - When that put-back itself fails (a rename refused the Windows way), the
 *   command says the old key is in the named backup file, keeps the backup and
 *   fails with exit status 1.
 * - When a damaged key file cannot be kept as a backup (the copy fails), the
 *   command stops before writing anything and leaves the damaged file in
 *   place.
 *
 * Each test uses its own temporary instance root with no database in it. The
 * pepper is a throwaway value made here; no assertion prints it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const { restoreKey } = require(path.join(QUILLTAP_PKG, 'lib', 'dbkey-restore'));
const { INTERNAL_PASSPHRASE, encryptDbKey, writeDbKeyFile } = require(path.join(QUILLTAP_PKG, 'lib', 'dbkey'));
const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));

// The read-back check unwraps the file it just wrote with `tryDecryptDbKey`;
// a test that sets `mockReadBack.fail` makes every unwrap answer null, so the
// check fails as it would over a file that did not hold the pepper.
const mockReadBack = { fail: false, throwOnCall: 0, calls: 0 };
jest.mock('../../../../packages/quilltap/lib/dbkey', () => {
  const actual = jest.requireActual('../../../../packages/quilltap/lib/dbkey');
  return {
    INTERNAL_PASSPHRASE: actual.INTERNAL_PASSPHRASE,
    getDbKeyPath: actual.getDbKeyPath,
    hashPepper: actual.hashPepper,
    // `throwOnCall: n` makes the n-th read throw a parse error whose message
    // carries a marker, to show the message is never printed.
    readDbKeyFile: (dataDir) => {
      mockReadBack.calls += 1;
      if (mockReadBack.calls === mockReadBack.throwOnCall) {
        throw new SyntaxError('Unexpected token in JSON: MARKER-NEVER-PRINTED');
      }
      return actual.readDbKeyFile(dataDir);
    },
    encryptDbKey: actual.encryptDbKey,
    preserveExtraFields: actual.preserveExtraFields,
    writeDbKeyFile: actual.writeDbKeyFile,
    putBackDbKeyFile: actual.putBackDbKeyFile,
    writeDbKeyBackup: actual.writeDbKeyBackup,
    tryDecryptDbKey: (data, passphrase) => (mockReadBack.fail ? null : actual.tryDecryptDbKey(data, passphrase)),
  };
});

const PEPPER = crypto.randomBytes(32).toString('base64');
const DAMAGED = '{\n  "version": 1,\n  "algorithm": "aes-';

// `acquireWriteLock` hooks the process's exit and termination signals; take
// off whatever each test added (as lock-helpers.test.js does).
const HOOKED_EVENTS = ['exit', 'SIGINT', 'SIGTERM'];
let listenersBefore;
let root;
let dataDir;
let keyPath;
let printed;
let savedPepper;

beforeEach(() => {
  listenersBefore = new Map(HOOKED_EVENTS.map((event) => [event, process.listeners(event)]));
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-restore-rollback-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  keyPath = path.join(dataDir, 'quilltap.dbkey');
  printed = '';
  const stream = { write: (text) => { printed += text; return true; } };
  output.setCurrent(output.createOutput({ stdout: stream, stderr: stream, noInput: true }));
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;
  mockReadBack.fail = false;
  mockReadBack.throwOnCall = 0;
  mockReadBack.calls = 0;
});

afterEach(() => {
  jest.restoreAllMocks();
  output.resetCurrent();
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  for (const [event, kept] of listenersBefore) {
    for (const listener of process.listeners(event)) {
      if (!kept.includes(listener)) process.removeListener(event, listener);
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** Run the command as `--write --no-passphrase -d <root>` would. */
function restore() {
  return restoreKey({
    dataDir: root,
    write: true,
    noPassphrase: true,
    guard: { confirmWrite: async () => true, dryRun: (record) => ({ ...record, dryRun: true }) },
    resolve: () => ({ source: 'instance-flag', dataDir, instanceName: null, root }),
  });
}

const backups = () => fs.readdirSync(dataDir).filter((n) => n.startsWith('quilltap.dbkey.bak-'));
const leftovers = () => fs.readdirSync(dataDir).filter((n) => n !== 'quilltap.dbkey' && !n.startsWith('quilltap.dbkey.bak-'));

/** Every rename onto the key file. */
function watchKeyRenames(failOnCall = 0) {
  const realRename = fs.renameSync;
  let calls = 0;
  return jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to) === keyPath) {
      calls += 1;
      if (calls === failOnCall) {
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      }
    }
    return realRename(from, to);
  });
}

describe('when the read-back check fails', () => {
  it('puts the previous file back from its backup through the atomic write', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const before = fs.readFileSync(keyPath);
    mockReadBack.fail = true;
    const rename = watchKeyRenames();
    const copy = jest.spyOn(fs, 'copyFileSync');

    await expect(restore()).rejects.toMatchObject({
      code: 'ERROR',
      exitCode: 1,
      message: 'Wrote the .dbkey but could not read the pepper back — restored the previous file.',
    });

    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    // Once for the rebuilt file, once for the put-back; nothing copied onto the key file.
    expect(rename.mock.calls.filter(([, to]) => String(to) === keyPath)).toHaveLength(2);
    expect(copy.mock.calls.filter(([, to]) => String(to) === keyPath)).toEqual([]);
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, backups()[0])).equals(before)).toBe(true);
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    expect(leftovers()).toEqual([]);
  });

  it('says where the old key is, keeps the backup and fails when the put-back cannot be written', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const before = fs.readFileSync(keyPath);
    mockReadBack.fail = true;
    watchKeyRenames(2);

    const error = await restore().catch((e) => e);

    const kept = backups();
    expect(kept).toHaveLength(1);
    const backupPath = path.join(dataDir, kept[0]);
    expect(error).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(error.message).toBe(
      'Wrote the .dbkey but could not read the pepper back, and could not put the previous file back ' +
      `(EIO: i/o error, rename). The previous key file is kept at ${backupPath}.`,
    );
    expect(fs.readFileSync(backupPath).equals(before)).toBe(true);
    expect(leftovers()).toEqual([]);
  });
});

describe('when the read-back throws (rework 6)', () => {
  it('treats it as a failed round trip, puts the previous file back and never prints the message', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const before = fs.readFileSync(keyPath);
    // Read 1 is "what is on disk"; read 2 is the read-back.
    mockReadBack.throwOnCall = 2;

    const error = await restore().catch((e) => e);

    expect(error).toMatchObject({
      code: 'ERROR',
      exitCode: 1,
      message: 'Wrote the .dbkey but could not read the pepper back — restored the previous file.',
    });
    expect(printed.includes('MARKER-NEVER-PRINTED')).toBe(false);
    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    expect(backups()).toHaveLength(1);
  });
});

describe('when the read-back fails and there was no previous file (rework 6)', () => {
  it('says there was nothing to put back, leaves the file and fails', async () => {
    mockReadBack.fail = true;

    const error = await restore().catch((e) => e);

    expect(error).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(error.message).toBe(
      'Wrote the .dbkey but could not read the pepper back. There was no previous key file to put back; ' +
      `the unverified file is left at ${keyPath}.`,
    );
    expect(fs.existsSync(keyPath)).toBe(true);
    expect(backups()).toEqual([]);
    expect(leftovers()).toEqual([]);
  });
});

describe('the backup goes through the safe write (rework 7)', () => {
  it('leaves no partial backup and no temporary file when the backup write fails part-way', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const before = fs.readFileSync(keyPath);
    const realWrite = fs.writeFileSync;
    jest.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (typeof file === 'number') {
        realWrite(file, Buffer.from(data).subarray(0, 10), options);
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      }
      return realWrite(file, data, options);
    });

    const error = await restore().catch((e) => e);

    expect(error).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(error.message).toBe(
      'Could not keep the existing .dbkey as a backup (ENOSPC: no space left on device, write); nothing was written.',
    );
    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    expect(backups()).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('writes the backup byte for byte, 0600', async () => {
    fs.writeFileSync(keyPath, DAMAGED, { mode: 0o644 });

    await restore();

    expect(backups()).toHaveLength(1);
    const backupPath = path.join(dataDir, backups()[0]);
    expect(fs.readFileSync(backupPath, 'utf8') === DAMAGED).toBe(true);
    expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
  });
});

describe('a damaged key file that cannot be kept as a backup', () => {
  it('stops before writing and leaves the damaged file in place', async () => {
    fs.writeFileSync(keyPath, DAMAGED, { mode: 0o600 });
    // The backup's write fails (a full disk) before anything is renamed.
    const realWrite = fs.writeFileSync;
    jest.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (typeof file === 'number') {
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      }
      return realWrite(file, data, options);
    });
    const rename = watchKeyRenames();

    const error = await restore().catch((e) => e);

    expect(error).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(error.message).toBe(
      'Could not keep the existing .dbkey as a backup (ENOSPC: no space left on device, write); nothing was written.',
    );
    expect(fs.readFileSync(keyPath, 'utf8') === DAMAGED).toBe(true);
    expect(rename.mock.calls.filter(([, to]) => String(to) === keyPath)).toEqual([]);
    expect(backups()).toEqual([]);
    expect(leftovers()).toEqual([]);
  });
});

describe('a rebuilt key file that is refused, or cannot be written safely', () => {
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  // Root may write a read-only file, and Windows has no 0400.
  const unlessRootOrWindows = isRoot || process.platform === 'win32' ? it.skip : it;

  unlessRootOrWindows('names the backup when the key file may not be written, and leaves the file as it was', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const before = fs.readFileSync(keyPath);
    fs.chmodSync(keyPath, 0o400);

    const error = await restore().catch((e) => e);

    const kept = backups();
    expect(kept).toHaveLength(1);
    const backupPath = path.join(dataDir, kept[0]);
    expect(error).toMatchObject({ code: 'ERROR', exitCode: 1 });
    expect(error.message.startsWith(`Could not write the .dbkey at ${keyPath} (EACCES`)).toBe(true);
    expect(error.message.endsWith(`The previous key file is kept at ${backupPath}.`)).toBe(true);
    expect(fs.readFileSync(keyPath).equals(before)).toBe(true);
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o400);
    expect(fs.readFileSync(backupPath).equals(before)).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('warns the person when the key file had to be written in place', async () => {
    writeDbKeyFile(dataDir, encryptDbKey(PEPPER, INTERNAL_PASSPHRASE));
    const realRename = fs.renameSync;
    // A key file bind-mounted on its own: every rename onto it is refused.
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === keyPath) {
        throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
      }
      return realRename(from, to);
    });

    await restore();

    expect(printed).toContain('Warning: The key file was written in place, not crash-safe');
    expect(printed).toContain(`(${keyPath}, EBUSY)`);
    expect(printed.includes(PEPPER)).toBe(false);
    expect(backups()).toHaveLength(1);
    expect(leftovers()).toEqual([]);
  });
});
