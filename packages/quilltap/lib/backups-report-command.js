'use strict';

/**
 * `quilltap db backups` — which Quilltap version last opened each database
 * backup in `<data>/backups/`.
 *
 * Read-only. It never writes a backup, never decrypts more than it reads, and
 * never downloads a cloud-evicted file: one still in the cloud is listed and
 * left unread.
 *
 * Two kinds of backup live there:
 *   - the server's start-up backups, one file per database, named
 *     `quilltap[-llm-logs|-mount-index]-YYYY-MM-DDTHHmmss.db` in the server's
 *     local time (`lib/database/backends/sqlite/physical-backup.ts`);
 *   - `quilltap db backup` snapshots, a folder `YYYY-MM-DDTHH-MM-SS` named in
 *     UTC, holding the live file names.
 *
 * What a main-database backup says about the version that opened it:
 *   - `instance_settings.highest_app_version` (written at every start since
 *     3.3.0, and only ever raised in practice: an older version refuses to
 *     open the database). The daily backup is taken before the migrations
 *     run, and so before this start writes its stamp; the backup the backend
 *     starts, without waiting, when it connects can land on either side of
 *     it. So the stamp names the version that made the backup or the one
 *     that started just before it.
 *   - `migrations_state.quilltapVersion` of the newest ledger row: the last
 *     version that ran a migration. A floor, not the version that opened it.
 * An LLM-logs or mount-index backup carries neither; it shares the verdict of
 * the main backup taken at the same start. That is the latest main backup
 * before it: a start backs up main first, and on the daily path a full VACUUM
 * of each database runs before the next one is backed up, so on a large
 * instance a sibling can be stamped many minutes after its main backup.
 */

const fs = require('fs');
const path = require('path');
const { printDefaultInstanceHint, loadDbKey, openEncryptedDb, cliCore } = require('./db-helpers');
const { migrationState } = require('./migrations-commands');
const { isDatalessStat } = require('./file-verify-commands');
const { out } = require('./cli/output');

const STAMP = '(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2})(\\d{2})(\\d{2})';

/** The server's start-up backup names. The main pattern must come last: its prefix is the others' prefix. */
const STARTUP_PATTERNS = [
  { database: 'llm-logs', re: new RegExp(`^quilltap-llm-logs-${STAMP}\\.db$`) },
  { database: 'mount-index', re: new RegExp(`^quilltap-mount-index-${STAMP}\\.db$`) },
  { database: 'main', re: new RegExp(`^quilltap-${STAMP}\\.db$`) },
];

/** A `db backup` snapshot folder and the files it holds. */
const SNAPSHOT_DIR = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})$/;
const SNAPSHOT_FILES = {
  'quilltap.db': 'main',
  'quilltap-llm-logs.db': 'llm-logs',
  'quilltap-mount-index.db': 'mount-index',
};

const CONNECTIONS = { main: 'main', 'llm-logs': 'llm-logs', 'mount-index': 'mount-index' };

/**
 * How far after its main backup a sibling may be stamped and still belong to
 * the same start. One start backs up main, then llm-logs, then mount-index,
 * but the daily optimize VACUUMs each database before backing up the next, so
 * the gap can run to many minutes. The bound is the backup gate: each
 * database is backed up at most once every 24 hours, so a main backup more
 * than that before a sibling is from another start.
 */
const SAME_START_WINDOW_MS = 24 * 60 * 60 * 1000;

const PLAINTEXT_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

// ---------- finding the backups ----------

function stampOf(m) {
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

/** Milliseconds for ordering and grouping only: the clock is taken as written. */
function orderOf(m) {
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function statOrNull(full) {
  try {
    return fs.statSync(full);
  } catch {
    return null;
  }
}

/**
 * Every backup file in `backupsDir`, oldest first: `{ file, path, database,
 * kind, takenAt, clock, order, bytes, inCloud }`.
 */
function findBackups(backupsDir) {
  let entries;
  try {
    entries = fs.readdirSync(backupsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (entry.isFile()) {
      for (const { database, re } of STARTUP_PATTERNS) {
        const m = re.exec(entry.name);
        if (!m) continue;
        const full = path.join(backupsDir, entry.name);
        const stat = statOrNull(full);
        if (stat) {
          found.push({
            file: entry.name, path: full, database, kind: 'startup',
            takenAt: stampOf(m), clock: 'local', order: orderOf(m),
            bytes: stat.size, inCloud: isDatalessStat(stat),
          });
        }
        break;
      }
    } else if (entry.isDirectory()) {
      const m = SNAPSHOT_DIR.exec(entry.name);
      if (!m) continue;
      for (const [name, database] of Object.entries(SNAPSHOT_FILES)) {
        const full = path.join(backupsDir, entry.name, name);
        const stat = statOrNull(full);
        if (!stat || !stat.isFile()) continue;
        found.push({
          file: path.join(entry.name, name), path: full, database, kind: 'snapshot',
          takenAt: stampOf(m), clock: 'utc', order: orderOf(m),
          bytes: stat.size, inCloud: isDatalessStat(stat),
        });
      }
    }
  }
  const rank = { main: 0, 'llm-logs': 1, 'mount-index': 2 };
  return found.sort((a, b) => a.order - b.order || rank[a.database] - rank[b.database]);
}

/**
 * Give each backup a `set`: the `takenAt` of the main backup made at the same
 * start (a snapshot folder is one set), or null when there is none. A start-up
 * sibling belongs to the latest start-up main backup at or before it, within
 * SAME_START_WINDOW_MS, unless another backup of its own database falls
 * between the two: one start backs up each database once, so that one is the
 * main backup's sibling and this one is from a later start.
 */
function groupIntoSets(backups) {
  const mains = backups.filter((b) => b.database === 'main');
  for (const b of backups) {
    if (b.database === 'main') {
      b.set = b.takenAt;
      continue;
    }
    let owner;
    if (b.kind === 'snapshot') {
      owner = mains.filter((m) => m.kind === 'snapshot' && path.dirname(m.file) === path.dirname(b.file)).pop();
    } else {
      owner = mains
        .filter((m) => m.kind === 'startup' && b.order >= m.order && b.order - m.order <= SAME_START_WINDOW_MS)
        .pop();
      const claimed = owner && backups.some((s) => s !== b && s.kind === 'startup' && s.database === b.database
        && s.order >= owner.order && s.order < b.order);
      if (claimed) owner = undefined;
    }
    b.set = owner ? owner.takenAt : null;
  }
  return backups;
}

// ---------- reading one backup ----------

function isPlaintext(full) {
  let fd;
  try {
    fd = fs.openSync(full, 'r');
    const header = Buffer.alloc(PLAINTEXT_HEADER.length);
    fs.readSync(fd, header, 0, header.length, 0);
    return header.equals(PLAINTEXT_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

/** What a main-database backup records about the versions that opened it. */
function readMainEvidence(db) {
  const evidence = { stamp: null, latestMigration: null, createdBy: null, migrationsRecorded: 0, pending: null };
  if (tableExists(db, 'instance_settings')) {
    const row = db.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = 'highest_app_version'`).get();
    evidence.stamp = row ? row.value : null;
  }
  if (tableExists(db, 'migrations_state')) {
    const latest = db.prepare(
      'SELECT quilltapVersion AS version, completedAt AS at FROM migrations_state ORDER BY completedAt DESC LIMIT 1',
    ).get();
    evidence.latestMigration = latest || null;
    const born = db.prepare(`SELECT quilltapVersion AS version FROM migrations_state WHERE id = 'sqlite-initial-schema-v1'`).get();
    evidence.createdBy = born ? born.version : null;
    evidence.migrationsRecorded = db.prepare('SELECT COUNT(*) AS n FROM migrations_state').get().n;
    evidence.pending = migrationState(db).pending.length;
  }
  return evidence;
}

/**
 * Open one backup read-only and read what it holds: `{ encrypted, readable,
 * reason?, evidence? }`. A plaintext file (from before 3.2) opens without the key.
 */
function readBackup(backup, pepper) {
  if (backup.inCloud) return { encrypted: null, readable: false, reason: 'in the cloud; not downloaded' };
  const plaintext = isPlaintext(backup.path);
  let db;
  try {
    db = openEncryptedDb(backup.path, plaintext ? null : pepper, {
      readonly: true,
      friendlyName: 'backup',
      connection: CONNECTIONS[backup.database],
    });
  } catch (err) {
    return { encrypted: !plaintext, readable: false, reason: err.message.split('\n')[0] };
  }
  try {
    const result = { encrypted: !plaintext, readable: true };
    if (backup.database === 'main') result.evidence = readMainEvidence(db);
    return result;
  } catch (err) {
    return { encrypted: !plaintext, readable: false, reason: err.message.split('\n')[0] };
  } finally {
    try { db.close(); } catch { /* closing a read-only handle */ }
  }
}

// ---------- the verdict ----------

/**
 * Which version opened a main backup, from its evidence: `{ openedBy, atLeast,
 * basis }`. `openedBy` is the stamp (that start or the one before it);
 * `atLeast` the newest version the backup proves opened it; `basis` is
 * 'stamp', 'migrations' (no stamp: before 3.3.0) or 'none'.
 */
function judge(evidence, compareVersions) {
  if (!evidence) return { openedBy: null, atLeast: null, basis: 'none' };
  const floor = evidence.latestMigration ? evidence.latestMigration.version : null;
  if (evidence.stamp) {
    const atLeast = floor && compareVersions(floor, evidence.stamp) > 0 ? floor : evidence.stamp;
    return { openedBy: evidence.stamp, atLeast, basis: 'stamp' };
  }
  if (floor) return { openedBy: null, atLeast: floor, basis: 'migrations' };
  return { openedBy: null, atLeast: null, basis: 'none' };
}

// ---------- the report ----------

function cliVersion() {
  return require('./cli/help').version();
}

function megabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function verdictText(row) {
  if (!row.readable) return row.reason;
  if (row.database !== 'main') {
    if (!row.set) return 'no main backup from the same start';
    return row.openedBy ? `${row.openedBy} (same start as main)` : row.atLeast ? `${row.atLeast} or later (same start as main)` : '—';
  }
  if (row.basis === 'stamp') return row.openedBy;
  if (row.basis === 'migrations') return `${row.atLeast} or later (no stamp)`;
  return 'no version recorded';
}

/**
 * `data`: `{ backupsDir, cliVersion, backups: [...] }`, oldest first. Each
 * backup: `file`, `database`, `kind`, `takenAt` (as named), `clock`
 * ('local' | 'utc'), `bytes`, `inCloud`, `set`, `encrypted`, `readable`,
 * `reason`, `openedBy`, `atLeast`, `basis`, `newerThanCli`, and for a main
 * backup `stamp`, `latestMigration`, `createdBy`, `migrationsRecorded`,
 * `pending`.
 */
async function backups(input, ctx) {
  const o = out();
  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  const backupsDir = path.join(resolved.dataDir, 'backups');
  const { compareVersions } = cliCore();
  const mine = cliVersion();

  const found = groupIntoSets(findBackups(backupsDir));
  const anyEncrypted = found.some((b) => !b.inCloud && !isPlaintext(b.path));
  const pepper = anyEncrypted ? await loadDbKey(resolved.dataDir, resolved.passphrase) : null;

  const rows = found.map((b) => {
    const read = readBackup(b, pepper);
    const evidence = read.evidence || null;
    const row = {
      file: b.file, database: b.database, kind: b.kind, takenAt: b.takenAt, clock: b.clock,
      bytes: b.bytes, inCloud: b.inCloud, set: b.set,
      encrypted: read.encrypted, readable: read.readable, reason: read.reason || null,
      ...(b.database === 'main' ? {
        stamp: evidence ? evidence.stamp : null,
        latestMigration: evidence ? evidence.latestMigration : null,
        createdBy: evidence ? evidence.createdBy : null,
        migrationsRecorded: evidence ? evidence.migrationsRecorded : null,
        pending: evidence ? evidence.pending : null,
      } : {}),
      ...judge(evidence, compareVersions),
    };
    return row;
  });

  // A sibling shares the verdict of its set's main backup.
  const mainBySet = new Map(rows.filter((r) => r.database === 'main').map((r) => [r.set, r]));
  for (const row of rows) {
    if (row.database === 'main' || !row.set) continue;
    const main = mainBySet.get(row.set);
    if (main) Object.assign(row, { openedBy: main.openedBy, atLeast: main.atLeast, basis: main.basis });
  }
  for (const row of rows) {
    row.newerThanCli = Boolean(row.atLeast && compareVersions(row.atLeast, mine) > 0);
  }

  if (!o.json) {
    if (rows.length === 0) {
      o.line(`No backups in ${backupsDir}.`);
    } else {
      o.line(`Backups in ${backupsDir}, oldest first. Times are as named: start-up backups in the server's local time, db backup folders in UTC.`);
      o.line('');
      o.table(rows.map((r) => ({
        taken: `${r.takenAt}${r.clock === 'utc' ? ' UTC' : ''}`,
        database: r.database,
        size: megabytes(r.bytes),
        'opened by': verdictText(r),
        pending: r.database === 'main' && r.pending !== null && r.pending !== undefined ? String(r.pending) : '',
      })));
      const newer = rows.filter((r) => r.newerThanCli);
      o.line('');
      o.line('"Opened by" is the version stamp: the version that made the backup, or the one that started just before it.');
      o.line('"Pending" counts migrations this version of the CLI knows that the backup has not recorded.');
      if (newer.length) {
        o.line(`${newer.length} backup(s) were opened by a newer Quilltap than this CLI (${mine}); this version would refuse them.`);
      }
    }
  }

  return { backupsDir, cliVersion: mine, backups: rows };
}

module.exports = {
  handlers: { backups },
  findBackups,
  groupIntoSets,
  judge,
};
