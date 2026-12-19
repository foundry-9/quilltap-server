/**
 * `quilltap db backups`: which version last opened each backup in
 * <data>/backups. Runs the handler in-process against real database files:
 * a plaintext pair from before encryption (no version stamp, so the verdict
 * is the migration record's floor), an encrypted start-up set, a mount-index
 * backup with no main backup from its start, a `db backup` snapshot folder
 * stamped newer than this CLI, a backup under another key, and a file whose
 * name is not a backup's.
 *
 * Guards:
 *   - packages/quilltap/lib/backups-report-command.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomBytes } = require('crypto');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const report = require(path.join(QUILLTAP_PKG, 'lib', 'backups-report-command'));
const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
const { pinDbKey } = require(path.join(QUILLTAP_PKG, 'lib', 'db-helpers'));

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    return require(path.join(QUILLTAP_PKG, '..', '..', 'node_modules', 'better-sqlite3'));
  }
}

/** A database file, encrypted with `pepper` unless it is null. */
function makeDb(file, pepper, build) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const Database = loadDriver();
  const db = new Database(file);
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  db.exec('CREATE TABLE marker (id INTEGER PRIMARY KEY)');
  if (build) build(db);
  db.close();
}

function ledger(rows) {
  return (db) => {
    db.exec('CREATE TABLE migrations_state (id TEXT PRIMARY KEY, completedAt TEXT NOT NULL, quilltapVersion TEXT NOT NULL, itemsAffected INTEGER, message TEXT)');
    const insert = db.prepare('INSERT INTO migrations_state (id, completedAt, quilltapVersion, itemsAffected, message) VALUES (?, ?, ?, 0, ?)');
    for (const [id, at, version] of rows) insert.run(id, at, version, '');
  };
}

function stamped(version, rows) {
  return (db) => {
    ledger(rows)(db);
    db.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare("INSERT INTO instance_settings (key, value) VALUES ('highest_app_version', ?)").run(version);
  };
}

describe('db backups', () => {
  let root;
  let dataDir;
  let backupsDir;
  let pepper;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-backups-report-'));
    dataDir = path.join(root, 'data');
    backupsDir = path.join(dataDir, 'backups');
    pepper = randomBytes(32).toString('base64');
    pinDbKey(dataDir, pepper);
    output.setCurrent(output.createOutput({ json: true }));

    // Before encryption and before the version stamp: plaintext, ledger only.
    makeDb(path.join(backupsDir, 'quilltap-2026-03-03T101543.db'), null, ledger([
      ['sqlite-initial-schema-v1', '2026-01-31T03:48:42.240Z', '2.9.0-dev.1'],
      ['some-later-migration-v1', '2026-03-02T13:09:52.515Z', '3.2.0-dev.21'],
    ]));
    makeDb(path.join(backupsDir, 'quilltap-llm-logs-2026-03-03T101550.db'), null);

    // An encrypted start-up set: main stamped, its siblings seconds later.
    makeDb(path.join(backupsDir, 'quilltap-2026-12-17T224614.db'), pepper, stamped('4.19.0', [
      ['sqlite-initial-schema-v1', '2026-01-31T03:48:42.240Z', '2.9.0-dev.1'],
      ['newest-v1', '2026-12-15T10:57:45.672Z', '4.19.0-dev.64'],
    ]));
    makeDb(path.join(backupsDir, 'quilltap-llm-logs-2026-12-17T224623.db'), pepper);
    makeDb(path.join(backupsDir, 'quilltap-mount-index-2026-12-17T224625.db'), pepper);

    // A mount-index backup kept by retention without its start's main backup.
    makeDb(path.join(backupsDir, 'quilltap-mount-index-2026-11-20T075611.db'), pepper);

    // A `db backup` snapshot folder, stamped by a Quilltap newer than this CLI.
    makeDb(path.join(backupsDir, '2026-12-18T05-00-00', 'quilltap.db'), pepper, stamped('99.0.0', []));
    makeDb(path.join(backupsDir, '2026-12-18T05-00-00', 'quilltap-mount-index.db'), pepper);

    // Another instance's key.
    makeDb(path.join(backupsDir, 'quilltap-2026-12-10T000000.db'), randomBytes(32).toString('base64'));

    // Not a backup's name.
    fs.writeFileSync(path.join(backupsDir, 'notes.txt'), 'not a database');
  });

  afterEach(() => {
    output.resetCurrent();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function run() {
    const ctx = { instance: () => ({ root, dataDir, passphrase: null, source: 'data-dir-flag' }) };
    const data = await report.handlers.backups({ args: [], flags: {} }, ctx);
    return { data, byFile: Object.fromEntries(data.backups.map((b) => [b.file, b])) };
  }

  it('lists every backup, oldest first, and nothing else', async () => {
    const { data } = await run();
    expect(data.backupsDir).toBe(backupsDir);
    expect(data.backups.map((b) => b.file)).toEqual([
      'quilltap-2026-03-03T101543.db',
      'quilltap-llm-logs-2026-03-03T101550.db',
      'quilltap-mount-index-2026-11-20T075611.db',
      'quilltap-2026-12-10T000000.db',
      'quilltap-2026-12-17T224614.db',
      'quilltap-llm-logs-2026-12-17T224623.db',
      'quilltap-mount-index-2026-12-17T224625.db',
      path.join('2026-12-18T05-00-00', 'quilltap.db'),
      path.join('2026-12-18T05-00-00', 'quilltap-mount-index.db'),
    ]);
  });

  it('dates an unstamped plaintext backup by its newest migration record, as a lower bound', async () => {
    const { byFile } = await run();
    const main = byFile['quilltap-2026-03-03T101543.db'];
    expect(main).toMatchObject({
      database: 'main', kind: 'startup', takenAt: '2026-03-03 10:15:43', clock: 'local',
      encrypted: false, readable: true, stamp: null, createdBy: '2.9.0-dev.1', migrationsRecorded: 2,
      openedBy: null, atLeast: '3.2.0-dev.21', basis: 'migrations', newerThanCli: false,
    });
    expect(main.latestMigration).toEqual({ version: '3.2.0-dev.21', at: '2026-03-02T13:09:52.515Z' });
    expect(main.pending).toBeGreaterThan(0);
    expect(byFile['quilltap-llm-logs-2026-03-03T101550.db']).toMatchObject({
      set: '2026-03-03 10:15:43', encrypted: false, readable: true, atLeast: '3.2.0-dev.21', basis: 'migrations',
    });
  });

  it('names the stamped version, and the siblings of the same start share it', async () => {
    const { byFile } = await run();
    expect(byFile['quilltap-2026-12-17T224614.db']).toMatchObject({
      encrypted: true, readable: true, stamp: '4.19.0', openedBy: '4.19.0', atLeast: '4.19.0', basis: 'stamp',
    });
    for (const sibling of ['quilltap-llm-logs-2026-12-17T224623.db', 'quilltap-mount-index-2026-12-17T224625.db']) {
      expect(byFile[sibling]).toMatchObject({ set: '2026-12-17 22:46:14', openedBy: '4.19.0', basis: 'stamp' });
    }
  });

  it('pairs siblings stamped many minutes after their main backup, as the daily optimize leaves them', async () => {
    // The daily optimize VACUUMs main, then llm-logs, between the three backups.
    makeDb(path.join(backupsDir, 'quilltap-2026-12-01T090000.db'), pepper, stamped('4.18.2', []));
    makeDb(path.join(backupsDir, 'quilltap-llm-logs-2026-12-01T091200.db'), pepper);
    makeDb(path.join(backupsDir, 'quilltap-mount-index-2026-12-01T094500.db'), pepper);
    const { byFile } = await run();
    for (const sibling of ['quilltap-llm-logs-2026-12-01T091200.db', 'quilltap-mount-index-2026-12-01T094500.db']) {
      expect(byFile[sibling]).toMatchObject({ set: '2026-12-01 09:00:00', openedBy: '4.18.2', basis: 'stamp' });
    }
  });

  it('gives a main backup only one sibling of each database', async () => {
    makeDb(path.join(backupsDir, 'quilltap-2026-12-01T090000.db'), pepper, stamped('4.18.2', []));
    makeDb(path.join(backupsDir, 'quilltap-llm-logs-2026-12-01T090010.db'), pepper);
    // A later start whose main backup is gone: not the 09:00 start's.
    makeDb(path.join(backupsDir, 'quilltap-llm-logs-2026-12-01T180000.db'), pepper);
    const { byFile } = await run();
    expect(byFile['quilltap-llm-logs-2026-12-01T090010.db']).toMatchObject({ set: '2026-12-01 09:00:00' });
    expect(byFile['quilltap-llm-logs-2026-12-01T180000.db']).toMatchObject({ set: null, basis: 'none' });
  });

  it('leaves a backup with no main backup from its start undated', async () => {
    const { byFile } = await run();
    expect(byFile['quilltap-mount-index-2026-11-20T075611.db']).toMatchObject({
      set: null, readable: true, openedBy: null, atLeast: null, basis: 'none',
    });
  });

  it('reads a db backup snapshot folder as one set in UTC, and flags a version newer than this CLI', async () => {
    const { byFile } = await run();
    const main = byFile[path.join('2026-12-18T05-00-00', 'quilltap.db')];
    expect(main).toMatchObject({ kind: 'snapshot', clock: 'utc', takenAt: '2026-12-18 05:00:00', openedBy: '99.0.0', newerThanCli: true });
    expect(byFile[path.join('2026-12-18T05-00-00', 'quilltap-mount-index.db')]).toMatchObject({
      set: '2026-12-18 05:00:00', openedBy: '99.0.0', newerThanCli: true,
    });
  });

  it('reports a backup it cannot open instead of failing the report', async () => {
    const { byFile } = await run();
    const other = byFile['quilltap-2026-12-10T000000.db'];
    expect(other).toMatchObject({ encrypted: true, readable: false, openedBy: null, basis: 'none' });
    expect(other.reason).toMatch(/not a database|Cannot open/i);
  });

  it('reports an empty folder as no backups', async () => {
    fs.rmSync(backupsDir, { recursive: true, force: true });
    const { data } = await run();
    expect(data.backups).toEqual([]);
  });
});
