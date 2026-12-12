/**
 * @jest-environment node
 *
 * `db integrity`, `db optimize` and `db backup` with `--json` print exactly
 * one JSON document on stdout (#493). The per-database helpers used to print
 * a heading and progress lines before it.
 *
 * Drives the binary against a temporary instance of plain SQLite databases (no
 * `.dbkey`, so the CLI opens them without a key).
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

describe('db --json output is one JSON document', () => {
  let root;

  beforeEach(() => {
    const Database = loadDriver();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-json-purity-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    for (const file of ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db']) {
      const db = new Database(path.join(dataDir, file));
      db.exec('CREATE TABLE marker (id INTEGER PRIMARY KEY, label TEXT)');
      db.prepare('INSERT INTO marker (label) VALUES (?)').run(file);
      db.close();
    }
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('db integrity --json', () => {
    const r = runDb(root, ['integrity', '--json']);
    expect(r.status).toBe(0);
    const doc = JSON.parse(r.stdout).data;
    expect(doc.results).toHaveLength(3);
    expect(doc.results.every((x) => x.ok)).toBe(true);
  });

  it('db optimize --json', () => {
    const r = runDb(root, ['optimize', '--write', '--json']);
    expect(r.status).toBe(0);
    const doc = JSON.parse(r.stdout).data;
    expect(doc.results).toHaveLength(3);
    expect(doc.results.every((x) => x.skipped === false)).toBe(true);
  });

  it('db backup --json', () => {
    const out = path.join(root, 'snapshot');
    const r = runDb(root, ['backup', '--json', '--out', out]);
    expect(r.status).toBe(0);
    const doc = JSON.parse(r.stdout).data;
    expect(doc.summary).toEqual(expect.objectContaining({ ok: 3, total: 3 }));
    expect(fs.existsSync(path.join(out, 'quilltap.db'))).toBe(true);
  });

  it('without --json the progress text is still printed', () => {
    const r = runDb(root, ['integrity']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('integrity_check: ok');
  });
});
