/**
 * @jest-environment node
 *
 * `quilltap db count <table>` (4.16: `db --count <table>`, now a hidden alias)
 * counts a table whose name is also a `db` verb (#492). Drives the binary
 * against a plain SQLite fixture (no `.dbkey`, so the CLI opens it without a
 * key).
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

describe('quilltap db --count <table that is also a verb>', () => {
  let root;

  beforeEach(() => {
    const Database = loadDriver();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-count-int-'));
    fs.mkdirSync(path.join(root, 'data'));
    const db = new Database(path.join(root, 'data', 'quilltap.db'));
    db.exec('CREATE TABLE memories (id TEXT PRIMARY KEY); CREATE TABLE chats (id TEXT PRIMARY KEY);');
    db.prepare('INSERT INTO memories (id) VALUES (?)').run('a');
    db.prepare('INSERT INTO memories (id) VALUES (?)').run('b');
    db.prepare('INSERT INTO memories (id) VALUES (?)').run('c');
    db.close();
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each([
    ['memories', '3'],
    ['chats', '0'],
  ])('db count %s prints %s', (table, expected) => {
    const r = spawnSync(process.execPath, [BIN, 'db', 'count', table, '--data-dir', root], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(expected);
  });

  it('the old spelling db --count still counts, after its notice on stderr', () => {
    const r = spawnSync(process.execPath, [BIN, 'db', '--count', 'memories', '--data-dir', root], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('3');
    expect(r.stderr).toContain('"quilltap db --count <table>" is now "quilltap db count <table>"');
  });

  it('db count memories --json prints the count, and the database it found it in, as the envelope\'s data', () => {
    const r = spawnSync(process.execPath, [BIN, 'db', 'count', 'memories', '--json', '--data-dir', root], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data).toEqual({ table: 'memories', database: 'main', count: 3 });
  });
});
