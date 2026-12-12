/**
 * @jest-environment node
 *
 * `db optimize` fails (exit 1, code ERROR) when a database cannot be opened or
 * a step fails, with the whole per-database report in `error.details`, as
 * `db backup` does (#564). The other databases are still optimized.
 *
 * Drives the binary against a temporary instance of plain SQLite databases (no
 * `.dbkey`) in which one database file is garbage.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const BIN = path.join(QUILLTAP_PKG, 'bin', 'quilltap.js');

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}

function runDb(root, args) {
  return spawnSync(process.execPath, [BIN, 'db', ...args, '--data-dir', root], { encoding: 'utf8' });
}

describe('db optimize when a target fails', () => {
  let root;
  let dataDir;

  beforeEach(() => {
    const Database = loadDriver();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-optimize-fail-'));
    dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    for (const file of ['quilltap.db', 'quilltap-mount-index.db']) {
      const db = new Database(path.join(dataDir, file));
      db.exec('CREATE TABLE marker (id INTEGER PRIMARY KEY, label TEXT)');
      db.close();
    }
    // Not a database at all.
    fs.writeFileSync(path.join(dataDir, 'quilltap-llm-logs.db'), Buffer.alloc(4096, 0x61));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('--json exits 1 with the report in error.details, and the others are optimized', () => {
    const r = runDb(root, ['optimize', '--write', '--json']);
    expect(r.status).toBe(1);
    const doc = JSON.parse(r.stdout);
    expect(doc.ok).toBe(false);
    expect(doc.error.code).toBe('ERROR');
    expect(doc.error.message).toBe('1 of 3 databases could not be optimized');
    const results = doc.error.details.results;
    expect(results).toHaveLength(3);
    const failed = results.filter((x) => x.ok === false);
    expect(failed).toHaveLength(1);
    expect(failed[0].error).toEqual(expect.any(String));
    expect(failed[0].step).toEqual(expect.any(String));
    expect(failed[0].target).toBe('llm-logs');
    const good = results.filter((x) => x.ok !== false);
    expect(good).toHaveLength(2);
    expect(good.every((x) => x.skipped === false && x.steps.length === 3 && x.steps.every((s) => s.ok))).toBe(true);
  });

  it('a step that throws on an opened database is a failed target naming the step', () => {
    fs.writeFileSync(path.join(dataDir, 'quilltap-llm-logs.db'), '');
    const Database = loadDriver();
    const db = new Database(path.join(dataDir, 'quilltap-llm-logs.db'));
    db.exec('CREATE TABLE marker (id INTEGER PRIMARY KEY)');
    db.exec('BEGIN IMMEDIATE'); // a writer in the way: VACUUM cannot run
    try {
      const r = runDb(root, ['optimize', '--write', '--json']);
      expect(r.status).toBe(1);
      const failed = JSON.parse(r.stdout).error.details.results.filter((x) => x.ok === false);
      expect(failed).toHaveLength(1);
      expect(failed[0].step).toBe('VACUUM');
      expect(failed[0].steps[0]).toEqual(expect.objectContaining({ name: 'VACUUM', ok: false }));
    } finally {
      db.close();
    }
  });

  it('text mode exits 1 and still reports the others', () => {
    const r = runDb(root, ['optimize', '--write']);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('VACUUM');
    expect(r.stderr).toContain('1 of 3 databases could not be optimized');
  });

  it('a database the instance never had is still a skip, not a failure', () => {
    fs.rmSync(path.join(dataDir, 'quilltap-llm-logs.db'));
    const r = runDb(root, ['optimize', '--write', '--json']);
    expect(r.status).toBe(0);
    const doc = JSON.parse(r.stdout).data;
    expect(doc.results.filter((x) => x.skipped)).toHaveLength(1);
  });

  it('releases the lock on the failure path', () => {
    runDb(root, ['optimize', '--write', '--json']);
    expect(fs.existsSync(path.join(dataDir, 'quilltap.lock'))).toBe(false);
  });
});
