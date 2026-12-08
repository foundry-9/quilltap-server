'use strict';

/**
 * `quilltap maintenance` — manual trigger for the retention & cleanup sweeps
 * that otherwise run on the server's daily maintenance tick
 * (`lib/background-jobs/scheduled-maintenance.ts`).
 *
 * The CLI is plain Node — it cannot import the TypeScript `runScheduledMaintenance()`
 * and it speaks raw SQL to the encrypted databases. `maintenance run` is a DB
 * writer and is lock-gated: it claims `<dataDir>/quilltap.lock` and REFUSES
 * while a running server (or another writer) holds it, so it only ever touches
 * the database when the server is down. Because it can't reach the server, it
 * performs only the sweeps expressible as faithful direct SQL/fs:
 *   - finished background jobs (COMPLETED short window, DEAD longer window),
 *   - closed terminal sessions + their transcript files,
 *   - the orphaned-mount-index-file sweep.
 *
 * The stale-chat ASSET COLLAPSE is intentionally NOT performed here: it needs
 * the app's file-storage manager / `deleteWithGC` machinery (mount-blob →
 * link → byte GC), which lives in the server process. That sweep runs only on
 * the server's daily tick. `maintenance status` reports a stale-chat count so
 * you can see the backlog, but it does not estimate the per-asset reap.
 *
 * The retention windows are the server's own
 * (`lib/background-jobs/maintenance/retention-windows.ts`, from the core
 * bundle), and `status` reads the stale-chat window from the instance's
 * `dataRetention` setting with the server's `staleChatDaysFromSetting`.
 */

const fs = require('fs');
const path = require('path');
const {
  resolveDataDirAndPassphrase,
  printDefaultInstanceHint,
  openMainDb,
  openMountIndexDb,
  loadDbKey,
  cliCore,
} = require('./db-helpers');
const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');

const LAST_SWEEP_KEY = 'lastMaintenanceSweepAt';
const DATA_RETENTION_KEY = 'dataRetention';

function cutoffIso(days, now = Date.now()) {
  return cliCore().retentionCutoff(days, now).toISOString();
}

// ---------- argument parsing ----------

function parseFlags(args) {
  const flags = {
    dataDir: '',
    instance: '',
    passphrase: '',
    json: false,
    help: false,
  };
  const positional = [];
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    switch (a) {
      case '-d': case '--data-dir': flags.dataDir = args[++i]; break;
      case '-i': case '--instance': flags.instance = args[++i]; break;
      case '--passphrase': flags.passphrase = args[++i]; break;
      case '--json': flags.json = true; break;
      case '-h': case '--help': flags.help = true; break;
      default:
        if (!a.startsWith('-')) positional.push(a);
        else console.error(`unknown flag: ${a}`);
        break;
    }
    i++;
  }
  return { flags, positional };
}

function printHelp() {
  console.log(`Usage: quilltap maintenance <command> [options]

Commands:
  run                       Run the cleanup sweeps once (lock-gated; refuses
                            while the server holds the lock). Reaps finished
                            background jobs, closed terminal sessions + their
                            transcripts, and orphaned mount-index files.
  status                    Read-only: show the last sweep time and a dry-run
                            count of what would be reaped.

Note: the stale-chat asset collapse (superseded story-backgrounds & avatars)
runs only on the server's daily tick, not from this CLI.

Options:
  -d, --data-dir <path>     Use a specific data directory (instance root)
  -i, --instance <name>     Use a named instance
  --passphrase <pass>       Provide passphrase (prompts if needed)
  --json                    Output as JSON
  -h, --help                Show this help message

Examples:
  quilltap maintenance status
  quilltap maintenance status --instance Friday --json
  quilltap maintenance run --instance Friday
`);
}

// ---------- shared plumbing ----------

async function resolveAndKey(flags) {
  const resolved = resolveDataDirAndPassphrase(flags);
  printDefaultInstanceHint(resolved);
  const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
  return { resolved, pepper };
}

function readLastSweep(mainDb) {
  try {
    const row = mainDb
      .prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?')
      .get(LAST_SWEEP_KEY);
    return row ? row.value : null;
  } catch {
    return null;
  }
}

/**
 * The instance's stale-chat window in days: its `dataRetention` setting read
 * by the server's own rule, 30 when the row is missing or unreadable.
 */
function readStaleChatDays(mainDb) {
  let raw = null;
  try {
    const row = mainDb
      .prepare('SELECT "value" FROM "instance_settings" WHERE "key" = ?')
      .get(DATA_RETENTION_KEY);
    raw = row && typeof row.value === 'string' ? row.value : null;
  } catch {
    raw = null;
  }
  return cliCore().staleChatDaysFromSetting(raw);
}

function countOrphanedFiles(dataDir, pepper) {
  try {
    const mounts = openMountIndexDb(dataDir, pepper, { readonly: true });
    try {
      const row = mounts
        .prepare(
          'SELECT COUNT(*) AS n FROM doc_mount_files ' +
            'WHERE id NOT IN (SELECT DISTINCT fileId FROM doc_mount_file_links)'
        )
        .get();
      return row ? row.n : 0;
    } finally {
      mounts.close();
    }
  } catch {
    // Mount-index DB absent on this instance — nothing to count.
    return null;
  }
}

// ---------- command handlers ----------

async function handleStatus(flags) {
  let resolved;
  let pepper;
  let mainDb;
  try {
    ({ resolved, pepper } = await resolveAndKey(flags));
    mainDb = openMainDb(resolved.dataDir, pepper, { readonly: true });
  } catch (err) {
    console.error(`Error opening database: ${err.message}`);
    process.exit(1);
  }

  const {
    COMPLETED_JOB_RETENTION_DAYS,
    DEAD_JOB_RETENTION_DAYS,
    CLOSED_TERMINAL_RETENTION_DAYS,
  } = cliCore();
  const staleChatDays = readStaleChatDays(mainDb);
  const now = Date.now();
  const completedCutoff = cutoffIso(COMPLETED_JOB_RETENTION_DAYS, now);
  const deadCutoff = cutoffIso(DEAD_JOB_RETENTION_DAYS, now);
  const terminalCutoff = cutoffIso(CLOSED_TERMINAL_RETENTION_DAYS, now);
  const staleCutoff = cutoffIso(staleChatDays, now);

  const reapableCompleted = mainDb
    .prepare(
      "SELECT COUNT(*) AS n FROM background_jobs " +
        "WHERE status = 'COMPLETED' AND completedAt IS NOT NULL AND completedAt < ?"
    )
    .get(completedCutoff).n;
  const reapableDead = mainDb
    .prepare(
      "SELECT COUNT(*) AS n FROM background_jobs " +
        "WHERE status = 'DEAD' AND completedAt IS NOT NULL AND completedAt < ?"
    )
    .get(deadCutoff).n;
  const closedTerminals = mainDb
    .prepare(
      'SELECT COUNT(*) AS n FROM terminal_sessions ' +
        'WHERE exitedAt IS NOT NULL AND exitedAt < ?'
    )
    .get(terminalCutoff).n;
  const staleChats = mainDb
    .prepare(
      'SELECT COUNT(*) AS n FROM chats WHERE COALESCE(lastMessageAt, updatedAt) < ?'
    )
    .get(staleCutoff).n;

  const lastSweep = readLastSweep(mainDb);
  mainDb.close();

  const orphanedFiles = countOrphanedFiles(resolved.dataDir, pepper);

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          lastMaintenanceSweepAt: lastSweep,
          reapableJobs: { completed: reapableCompleted, dead: reapableDead },
          closedTerminalSessions: closedTerminals,
          orphanedMountIndexFiles: orphanedFiles,
          staleChats,
          staleChatDays,
          note:
            'Stale-chat asset collapse runs on the server tick, not the CLI. ' +
            'staleChats is informational.',
        },
        null,
        2
      )
    );
  } else {
    console.log(`Last maintenance sweep:        ${lastSweep || '(never)'}`);
    console.log(`Reapable COMPLETED jobs:       ${reapableCompleted}  (older than ${COMPLETED_JOB_RETENTION_DAYS}d)`);
    console.log(`Reapable DEAD jobs:            ${reapableDead}  (older than ${DEAD_JOB_RETENTION_DAYS}d)`);
    console.log(`Closed terminal sessions:      ${closedTerminals}  (older than ${CLOSED_TERMINAL_RETENTION_DAYS}d)`);
    console.log(
      `Orphaned mount-index files:    ${orphanedFiles === null ? '(no mount-index db)' : orphanedFiles}`
    );
    console.log(`Stale chats:                   ${staleChats}  (no activity for ${staleChatDays}d)`);
    console.log('');
    console.log('Note: the stale-chat asset collapse runs on the server\'s daily tick,');
    console.log('not from this CLI. `maintenance run` reaps jobs, terminals, and orphans.');
  }
}

/**
 * Delete every `doc_mount_files` row that no link references, with its
 * payload. Returns how many file rows went.
 *
 * The payload rows (`doc_mount_documents`, `doc_mount_blobs`) are deleted
 * explicitly, before the file row: a mount index whose tables came from the
 * schema translator carries no foreign keys, so nothing cascades and a bare
 * delete of the file row would keep its payload forever. This MIRRORS the
 * server's `gcOrphanedFileRow` (`lib/mount-index/orphan-store-reaper.ts`),
 * which `sweepOrphanedFiles` runs for each orphan. Keep them in step. Both
 * payload tables are created lazily, so each is checked for first.
 *
 * One transaction: a failure part-way leaves nothing half-collected.
 */
function sweepOrphanedMountFiles(mountsDb) {
  const tableExists = (name) =>
    !!mountsDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (!tableExists('doc_mount_files') || !tableExists('doc_mount_file_links')) return 0;

  const orphaned = 'SELECT id FROM doc_mount_files WHERE id NOT IN (SELECT DISTINCT fileId FROM doc_mount_file_links)';
  const sweep = mountsDb.transaction(() => {
    for (const payloadTable of ['doc_mount_documents', 'doc_mount_blobs']) {
      if (tableExists(payloadTable)) {
        mountsDb.prepare(`DELETE FROM ${payloadTable} WHERE fileId IN (${orphaned})`).run();
      }
    }
    return mountsDb
      .prepare('DELETE FROM doc_mount_files WHERE id NOT IN (SELECT DISTINCT fileId FROM doc_mount_file_links)')
      .run().changes;
  });
  return sweep();
}

async function handleRun(flags) {
  let resolved;
  let pepper;
  try {
    ({ resolved, pepper } = await resolveAndKey(flags));
  } catch (err) {
    console.error(`Error opening database: ${err.message}`);
    process.exit(1);
  }

  // Lock-gated: refuse while a running server (or another writer) holds it.
  try {
    acquireWriteLock(resolved.dataDir);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const summary = {
    completedJobs: 0,
    deadJobs: 0,
    terminalRows: 0,
    terminalTranscripts: 0,
    orphanedFiles: 0,
  };

  let mainDb;
  let mountsDb;
  try {
    mainDb = openMainDb(resolved.dataDir, pepper, { readonly: false });

    const {
      COMPLETED_JOB_RETENTION_DAYS,
      DEAD_JOB_RETENTION_DAYS,
      CLOSED_TERMINAL_RETENTION_DAYS,
    } = cliCore();
    const now = Date.now();
    const completedCutoff = cutoffIso(COMPLETED_JOB_RETENTION_DAYS, now);
    const deadCutoff = cutoffIso(DEAD_JOB_RETENTION_DAYS, now);
    const terminalCutoff = cutoffIso(CLOSED_TERMINAL_RETENTION_DAYS, now);

    // 1. Finished background jobs.
    const jobTx = mainDb.transaction(() => {
      const completed = mainDb
        .prepare(
          "DELETE FROM background_jobs " +
            "WHERE status = 'COMPLETED' AND completedAt IS NOT NULL AND completedAt < ?"
        )
        .run(completedCutoff).changes;
      const dead = mainDb
        .prepare(
          "DELETE FROM background_jobs " +
            "WHERE status = 'DEAD' AND completedAt IS NOT NULL AND completedAt < ?"
        )
        .run(deadCutoff).changes;
      return { completed, dead };
    });
    const jobRes = jobTx();
    summary.completedJobs = jobRes.completed;
    summary.deadJobs = jobRes.dead;

    // 2. Closed terminal sessions + transcript files. Never select a session
    //    still running (exitedAt IS NULL). Transcripts live under
    //    <instanceRoot>/logs/terminals/<id>.log (data dir's sibling).
    const logsTerminalsDir = path.join(resolved.dataDir, '..', 'logs', 'terminals');
    const closed = mainDb
      .prepare(
        'SELECT id, transcriptPath FROM terminal_sessions ' +
          'WHERE exitedAt IS NOT NULL AND exitedAt < ?'
      )
      .all(terminalCutoff);
    const delTerminal = mainDb.prepare('DELETE FROM terminal_sessions WHERE id = ?');
    const terminalTx = mainDb.transaction((rows) => {
      let n = 0;
      for (const r of rows) {
        delTerminal.run(r.id);
        n++;
      }
      return n;
    });
    summary.terminalRows = terminalTx(closed);
    for (const r of closed) {
      const transcriptPath =
        r.transcriptPath || path.join(logsTerminalsDir, `${r.id}.log`);
      try {
        fs.unlinkSync(transcriptPath);
        summary.terminalTranscripts++;
      } catch (e) {
        if (e.code !== 'ENOENT') {
          console.error(`  warning: could not unlink transcript ${transcriptPath}: ${e.message}`);
        }
      }
    }

    // 3. Orphaned mount-index files (belt-and-suspenders). Mount-index DB may
    //    be absent on older instances — skip gracefully.
    try {
      mountsDb = openMountIndexDb(resolved.dataDir, pepper, { readonly: false });
      summary.orphanedFiles = sweepOrphanedMountFiles(mountsDb);
    } catch {
      summary.orphanedFiles = 0;
    }

    // Record the sweep time so the server's startup short-circuit honors it.
    mainDb
      .prepare(
        'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ' +
          'ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"'
      )
      .run(LAST_SWEEP_KEY, new Date().toISOString());
  } catch (err) {
    console.error(`Error during maintenance run: ${err.message}`);
    if (mountsDb) try { mountsDb.close(); } catch {}
    if (mainDb) try { mainDb.close(); } catch {}
    releaseWriteLock(resolved.dataDir);
    process.exit(1);
  }

  if (mountsDb) try { mountsDb.close(); } catch {}
  if (mainDb) try { mainDb.close(); } catch {}
  releaseWriteLock(resolved.dataDir);

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('Maintenance run complete:');
    console.log(`  Reaped COMPLETED jobs:       ${summary.completedJobs}`);
    console.log(`  Reaped DEAD jobs:            ${summary.deadJobs}`);
    console.log(`  Reaped terminal sessions:    ${summary.terminalRows}`);
    console.log(`  Removed transcript files:    ${summary.terminalTranscripts}`);
    console.log(`  Swept orphaned mount files:  ${summary.orphanedFiles}`);
    console.log('');
    console.log('(Stale-chat asset collapse runs on the server tick, not here.)');
  }
}

// ---------- main entry point ----------

async function maintenanceCommand(args) {
  const { flags, positional } = parseFlags(args);

  if (flags.help || positional.length === 0) {
    printHelp();
    return;
  }

  const verb = positional[0];
  switch (verb) {
    case 'status':
      await handleStatus(flags);
      break;
    case 'run':
      await handleRun(flags);
      break;
    default:
      console.error(`unknown maintenance command: ${verb}`);
      console.error('Use "quilltap maintenance --help" for usage.');
      process.exit(1);
  }
}

module.exports = {
  maintenanceCommand,
  sweepOrphanedMountFiles,
};
