/**
 * @jest-environment node
 *
 * `quilltap instances restore-key` over a key file that cannot be parsed
 * (#563, refactor-4-17-instance-core.md §6 Phase 11), driven through the
 * binary.
 *
 * Each test makes its own instance root in a temporary folder: a `data/`
 * folder holding only a damaged `quilltap.dbkey` (no database, so there is
 * nothing to prove the pepper against and the command says so). The pepper is
 * a throwaway value made here and passed in the environment, never printed;
 * the damaged file holds no key material, only the first bytes of a key
 * file's JSON.
 *
 * Before the fix the command stopped with the parser's raw `SyntaxError` in
 * every mode. After it: the preview says the file cannot be read and will be
 * kept; `--dry-run` writes nothing (no backup either); `--write` keeps the
 * damaged file byte for byte as `quilltap.dbkey.bak-<stamp>`, writes the
 * rebuilt key file, and the read-back check passes. A key file that cannot be
 * read for another reason (permissions) is not "damaged": the command stops
 * with an error naming the path and changes nothing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const BIN = path.join(QUILLTAP_PKG, 'bin', 'quilltap.js');
const { INTERNAL_PASSPHRASE, encryptDbKey, readDbKeyFile, tryDecryptDbKey } = require(path.join(QUILLTAP_PKG, 'lib', 'dbkey'));

const PEPPER = crypto.randomBytes(32).toString('base64');
/** The first bytes of a key file, cut off: what a torn write leaves. */
const DAMAGED = '{\n  "version": 1,\n  "algorithm": "aes-256-gcm",\n  "kdf": "pbk';

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

let root;
let dataDir;
let keyPath;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-restore-corrupt-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  keyPath = path.join(dataDir, 'quilltap.dbkey');
  fs.writeFileSync(keyPath, DAMAGED, { mode: 0o600 });
});

afterEach(() => {
  try { fs.chmodSync(keyPath, 0o600); } catch { /* removed by the test */ }
  fs.rmSync(root, { recursive: true, force: true });
});

function run(extra) {
  const r = spawnSync(process.execPath, [BIN, 'instances', 'restore-key', '-d', root, ...extra], {
    env: {
      ...process.env,
      NO_COLOR: '1',
      HOME: root,
      USERPROFILE: root,
      APPDATA: root,
      ENCRYPTION_MASTER_PEPPER: PEPPER,
    },
    input: '',
    encoding: 'utf8',
  });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { json = null; }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const backups = () => fs.readdirSync(dataDir).filter((n) => n.startsWith('quilltap.dbkey.bak-'));
const others = () => fs.readdirSync(dataDir).filter((n) => n !== 'quilltap.dbkey' && !n.startsWith('quilltap.dbkey.bak-'));
const unchanged = () => fs.readFileSync(keyPath, 'utf8') === DAMAGED;

describe('restore-key over a key file that cannot be parsed', () => {
  it('--write keeps the damaged file byte for byte, writes the rebuilt key and reads it back', () => {
    const r = run(['--write', '--no-passphrase']);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: expect.any(String) });
    expect(r.stderr).not.toMatch(/SyntaxError|JSON/);

    const kept = backups();
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, kept[0]), 'utf8') === DAMAGED).toBe(true);
    expect(r.stdout).toContain('The existing .dbkey cannot be parsed; it will be kept as a backup and replaced.');
    expect(r.stdout).toContain(`The existing .dbkey could not be parsed and has been kept as ${path.join(dataDir, kept[0])}.`);
    expect(r.stdout).toContain(`Wrote ${keyPath} (mode 0600).`);

    const written = readDbKeyFile(dataDir);
    expect(tryDecryptDbKey(written, INTERNAL_PASSPHRASE) === PEPPER).toBe(true);
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    // No lock and no temporary file left behind.
    expect(others()).toEqual([]);
    // Nothing of the key in the output.
    expect(r.stdout.includes(PEPPER) || r.stderr.includes(PEPPER)).toBe(false);
  });

  it('--write --json reports the damaged file and where it was kept', () => {
    const r = run(['--write', '--no-passphrase', '--json']);
    expect(r.status).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({
      existing: 'damaged',
      backupPath: path.join(dataDir, backups()[0]),
      passphrase: 'none',
    }));
  });

  it('an empty key file is damaged too', () => {
    fs.writeFileSync(keyPath, '');
    const r = run(['--write', '--no-passphrase']);
    expect(r.status).toBe(0);
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, backups()[0])).length).toBe(0);
    expect(tryDecryptDbKey(readDbKeyFile(dataDir), INTERNAL_PASSPHRASE) === PEPPER).toBe(true);
  });

  it('--dry-run says what it would do and writes nothing, not even a backup', () => {
    const r = run(['--dry-run', '--json']);
    expect({ status: r.status, error: r.json && r.json.error }).toEqual({ status: 0, error: undefined });
    expect(r.json.data).toEqual(expect.objectContaining({ dryRun: true, existing: 'damaged', backupPath: null }));
    expect(unchanged()).toBe(true);
    expect(backups()).toEqual([]);
    expect(others()).toEqual([]);

    const text = run(['--dry-run']);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('The existing .dbkey cannot be parsed; it will be kept as a backup and replaced.');
    expect(text.stdout).toContain(`Would write ${keyPath} (the current file is kept as a timestamped backup).`);
    expect(unchanged()).toBe(true);
    expect(backups()).toEqual([]);
  });

  it('without --write, off a terminal, previews it, changes nothing and exits 2', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^Error: Nothing was changed; add --write to apply, or --dry-run to preview\./m);
    expect(unchanged()).toBe(true);
    expect(backups()).toEqual([]);
  });

  (isRoot ? it.skip : it)('a key file that cannot be read (permissions) stops the command and changes nothing', () => {
    fs.chmodSync(keyPath, 0o000);
    const r = run(['--write', '--no-passphrase']);
    fs.chmodSync(keyPath, 0o600);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`Error: Could not read the existing .dbkey at ${keyPath}`);
    expect(r.stderr).toContain('EACCES');
    expect(unchanged()).toBe(true);
    expect(backups()).toEqual([]);
    expect(others()).toEqual([]);
  });
});

describe('restore-key over a legacy key file (rework 10: no CLI read rewrites the key file)', () => {
  let legacy;
  beforeEach(() => {
    // A real wrapping of the throwaway pepper, with the legacy flag.
    legacy = JSON.stringify({ ...encryptDbKey(PEPPER, INTERNAL_PASSPHRASE), hasPassphrase: false }, null, 2);
    fs.writeFileSync(keyPath, legacy, { mode: 0o600 });
  });
  const legacyUnchanged = () => fs.readFileSync(keyPath, 'utf8') === legacy;

  it('--dry-run leaves the legacy file byte for byte', () => {
    const r = run(['--dry-run']);
    expect(r.status).toBe(0);
    expect(legacyUnchanged()).toBe(true);
    expect(backups()).toEqual([]);
    expect(others()).toEqual([]);
  });

  it('a run without --write leaves the legacy file byte for byte', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(legacyUnchanged()).toBe(true);
  });

  it('--write keeps the legacy file byte for byte as the backup', () => {
    const r = run(['--write', '--no-passphrase']);
    expect(r.status).toBe(0);
    const kept = backups();
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dataDir, kept[0]), 'utf8') === legacy).toBe(true);
    expect(tryDecryptDbKey(readDbKeyFile(dataDir), INTERNAL_PASSPHRASE) === PEPPER).toBe(true);
  });
});
