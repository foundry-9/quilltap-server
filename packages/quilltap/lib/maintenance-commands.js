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
  printDefaultInstanceHint,
  openMainDb,
  openMountIndexDb,
  loadDbKey,
  cliCore,
} = require('./db-helpers');
const { acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
const { out } = require('./cli/output');
const { CliError } = require('./cli/errors');

const LAST_SWEEP_KEY = 'lastMaintenanceSweepAt';
const DATA_RETENTION_KEY = 'dataRetention';

function cutoffIso(days, now = Date.now()) {
  return cliCore().retentionCutoff(days, now).toISOString();
}

// ---------- shared plumbing ----------

/** The instance and its key, read once per run (the preview and the run share them). */
async function resolveAndKey(flags) {
  if (!flags.key) {
    const resolved = flags.ctx.instance();
    printDefaultInstanceHint(resolved);
    const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
    flags.key = { resolved, pepper };
  }
  return flags.key;
}

/**
 * A failure to reach the database as a CliError: one from the instance or
 * database doors passes through (NOT_FOUND, INPUT_REQUIRED, DB_OPEN_FAILED…);
 * anything else is DB_OPEN_FAILED.
 */
function openFailure(err) {
  if (err instanceof CliError) return err;
  return new CliError('DB_OPEN_FAILED', `Cannot open the database: ${err.message}`);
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

/**
 * `data`: `{ lastMaintenanceSweepAt, reapableJobs: { completed, dead },
 * closedTerminalSessions, orphanedMountIndexFiles, staleChats, staleChatDays,
 * note }`.
 */
async function handleStatus(flags) {
  let resolved;
  let pepper;
  let mainDb;
  try {
    ({ resolved, pepper } = await resolveAndKey(flags));
    mainDb = openMainDb(resolved.dataDir, pepper, { readonly: true });
  } catch (err) {
    throw openFailure(err);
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

  const data = {
    lastMaintenanceSweepAt: lastSweep,
    reapableJobs: { completed: reapableCompleted, dead: reapableDead },
    closedTerminalSessions: closedTerminals,
    orphanedMountIndexFiles: orphanedFiles,
    staleChats,
    staleChatDays,
    note:
      'Stale-chat asset collapse runs on the server tick, not the CLI. ' +
      'staleChats is informational.',
  };
  const o = out();
  if (!o.json) {
    o.line(`Last maintenance sweep:        ${lastSweep || '(never)'}`);
    o.line(`Reapable COMPLETED jobs:       ${reapableCompleted}  (older than ${COMPLETED_JOB_RETENTION_DAYS}d)`);
    o.line(`Reapable DEAD jobs:            ${reapableDead}  (older than ${DEAD_JOB_RETENTION_DAYS}d)`);
    o.line(`Closed terminal sessions:      ${closedTerminals}  (older than ${CLOSED_TERMINAL_RETENTION_DAYS}d)`);
    o.line(
      `Orphaned mount-index files:    ${orphanedFiles === null ? '(no mount-index db)' : orphanedFiles}`
    );
    o.line(`Stale chats:                   ${staleChats}  (no activity for ${staleChatDays}d)`);
    o.line('');
    o.line('Note: the stale-chat asset collapse runs on the server\'s daily tick,');
    o.line('not from this CLI. `maintenance run --write` reaps jobs, terminals, and orphans.');
  }
  return data;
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

/**
 * `data`: `{ completedJobs, deadJobs, terminalRows, terminalTranscripts,
 * orphanedFiles }`, what the sweep removed.
 */
async function handleRun(flags) {
  const ctx = flags.ctx;
  // Destructive (§5.5): without --write, the preview is what `maintenance
  // status` prints, and the guard decides.
  if (!ctx.flags.write) {
    const preview = await handleStatus(flags);
    if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
  }

  let resolved;
  let pepper;
  try {
    ({ resolved, pepper } = await resolveAndKey(flags));
  } catch (err) {
    throw openFailure(err);
  }

  // Lock-gated: refuse while a running server (or another writer) holds it.
  try {
    acquireWriteLock(resolved.dataDir);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(err.locked ? 'LOCKED' : 'ERROR', err.message);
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
          out().warn('TRANSCRIPT_NOT_REMOVED', `could not unlink transcript ${transcriptPath}: ${e.message}`, {
            text: `  warning: could not unlink transcript ${transcriptPath}: ${e.message}`,
          });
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
    if (mountsDb) try { mountsDb.close(); } catch {}
    if (mainDb) try { mainDb.close(); } catch {}
    releaseWriteLock(resolved.dataDir);
    throw new CliError('ERROR', `Maintenance run failed: ${err.message}`);
  }

  if (mountsDb) try { mountsDb.close(); } catch {}
  if (mainDb) try { mainDb.close(); } catch {}
  releaseWriteLock(resolved.dataDir);

  const o = out();
  if (!o.json) {
    o.line('Maintenance run complete:');
    o.line(`  Reaped COMPLETED jobs:       ${summary.completedJobs}`);
    o.line(`  Reaped DEAD jobs:            ${summary.deadJobs}`);
    o.line(`  Reaped terminal sessions:    ${summary.terminalRows}`);
    o.line(`  Removed transcript files:    ${summary.terminalTranscripts}`);
    o.line(`  Swept orphaned mount files:  ${summary.orphanedFiles}`);
    o.line('');
    o.line('(Stale-chat asset collapse runs on the server tick, not here.)');
  }
  return summary;
}

// ---------- handlers ----------

/** The options a maintenance verb reads, with the dispatcher's context. */
function options(input, ctx) {
  return { ctx };
}

const handlers = {
  status: (input, ctx) => handleStatus(options(input, ctx)),
  run: (input, ctx) => handleRun(options(input, ctx)),
};

module.exports = {
  handlers,
  sweepOrphanedMountFiles,
};
