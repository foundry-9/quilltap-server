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
 *   - the orphaned-mount-index-file sweep,
 *   - conversation chunks whose chat is gone, and embedding status rows whose
 *     entity (memory, conversation chunk, help doc, mount chunk) or embedding
 *     profile is gone (#699).
 *
 * The conversation RE-RENDER (oversize, token-dense and whisper-only chunks)
 * needs the job queue and the renderer, so it runs on the server's daily tick
 * and at start-up; `status` counts what it would take up.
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
 *
 * `maintenance run` does not record a sweep time (`lastMaintenanceSweepAt`),
 * because it runs only part of the server's daily pass, so the server still
 * does its own full pass.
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

function isMissingDatabase(err) {
  return err instanceof CliError && err.code === 'NOT_FOUND';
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
  let mounts;
  try {
    mounts = openMountIndexDb(dataDir, pepper, { readonly: true });
    if (!hasTable(mounts, 'doc_mount_files') || !hasTable(mounts, 'doc_mount_file_links')) {
      return { count: 0, error: null };
    }
    const row = mounts
      .prepare(
        'SELECT COUNT(*) AS n FROM doc_mount_files ' +
          'WHERE id NOT IN (SELECT DISTINCT fileId FROM doc_mount_file_links)'
      )
      .get();
    return { count: row ? row.n : 0, error: null };
  } catch (err) {
    if (isMissingDatabase(err)) return { count: null, error: null };
    return { count: null, error: err };
  } finally {
    if (mounts) try { mounts.close(); } catch {}
  }
}

// ---------- conversation chunks and embedding status (#699) ----------

/**
 * The entity types whose embedding status rows can be judged in the main
 * database, each with its owning table. MOUNT_CHUNK rows are judged against
 * the mount index separately. MIRRORS the server's `STATUS_OWNERS`
 * (`lib/embedding/prune-embedding-status.ts`); keep them in step.
 */
const MAIN_STATUS_OWNERS = {
  MEMORY: 'memories',
  CONVERSATION_CHUNK: 'conversation_chunks',
  HELP_DOC: 'help_docs',
};

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

const ORPHANED_CHUNKS_WHERE =
  'WHERE NOT EXISTS (SELECT 1 FROM "chats" c WHERE c."id" = "conversation_chunks"."chatId")';

/** Conversation chunks whose chat is gone; null when the tables are absent. */
function countOrphanedConversationChunks(mainDb) {
  if (!hasTable(mainDb, 'conversation_chunks') || !hasTable(mainDb, 'chats')) return null;
  return mainDb.prepare(`SELECT COUNT(*) AS n FROM "conversation_chunks" ${ORPHANED_CHUNKS_WHERE}`).get().n;
}

/**
 * Embedding status rows whose entity or profile is gone, counted or deleted
 * (`remove`). A type whose owning table is absent or unreadable is reported
 * as null and left alone: an unreadable table must never look like an empty
 * one. MIRRORS the server's `pruneEmbeddingStatus`.
 */
function judgeDeadStatusRows(mainDb, mountsDb, remove) {
  const result = { MEMORY: null, CONVERSATION_CHUNK: null, HELP_DOC: null, MOUNT_CHUNK: null, deletedProfiles: null };
  if (!hasTable(mainDb, 'embedding_status')) return result;

  for (const [entityType, table] of Object.entries(MAIN_STATUS_OWNERS)) {
    if (!hasTable(mainDb, table)) continue;
    const where =
      `WHERE "entityType" = ? AND NOT EXISTS ` +
      `(SELECT 1 FROM "${table}" t WHERE t."id" = "embedding_status"."entityId")`;
    result[entityType] = remove
      ? mainDb.prepare(`DELETE FROM "embedding_status" ${where}`).run(entityType).changes
      : mainDb.prepare(`SELECT COUNT(*) AS n FROM "embedding_status" ${where}`).get(entityType).n;
  }

  if (mountsDb && hasTable(mountsDb, 'doc_mount_chunks')) {
    const ids = mainDb
      .prepare(`SELECT DISTINCT "entityId" AS id FROM "embedding_status" WHERE "entityType" = 'MOUNT_CHUNK'`)
      .all()
      .map((r) => r.id);
    const exists = mountsDb.prepare('SELECT 1 FROM doc_mount_chunks WHERE id = ?');
    const dead = ids.filter((id) => !exists.get(id));
    if (remove && dead.length > 0) {
      const del = mainDb.prepare(`DELETE FROM "embedding_status" WHERE "entityType" = 'MOUNT_CHUNK' AND "entityId" = ?`);
      result.MOUNT_CHUNK = 0;
      for (const id of dead) result.MOUNT_CHUNK += del.run(id).changes;
    } else if (remove) {
      result.MOUNT_CHUNK = 0;
    } else {
      result.MOUNT_CHUNK = dead.length === 0
        ? 0
        : mainDb
          .prepare(`SELECT COUNT(*) AS n FROM "embedding_status" WHERE "entityType" = 'MOUNT_CHUNK' AND "entityId" IN (SELECT value FROM json_each(?))`)
          .get(JSON.stringify(dead)).n;
    }
  }

  if (hasTable(mainDb, 'embedding_profiles')) {
    const where = 'WHERE NOT EXISTS (SELECT 1 FROM "embedding_profiles" p WHERE p."id" = "embedding_status"."profileId")';
    result.deletedProfiles = remove
      ? mainDb.prepare(`DELETE FROM "embedding_status" ${where}`).run().changes
      : mainDb.prepare(`SELECT COUNT(*) AS n FROM "embedding_status" ${where}`).get().n;
  }
  return result;
}

const TOKEN_LIMIT_ERROR =
  `(LOWER(es."error") LIKE '%maximum context length%' OR LOWER(es."error") LIKE '%exceeds the context length%')`;

/**
 * What the server's conversation re-render would take up (informational; the
 * CLI cannot render). Each count is of chunks: un-embedded ones over the
 * per-chunk budget, FAILED "Empty input" ones (whispers only, which a render
 * no longer stores), and FAILED token-limit ones the renderer would now split
 * (the server's `exceedsChunkBudget`, through the core bundle). Null when the
 * tables are absent.
 */
function countChunksToRerender(mainDb) {
  if (!hasTable(mainDb, 'conversation_chunks') || !hasTable(mainDb, 'embedding_status')) return null;
  const { CHUNK_CHAR_BUDGET, exceedsChunkBudget } = cliCore();
  const oversize = mainDb
    .prepare('SELECT COUNT(*) AS n FROM "conversation_chunks" WHERE "embedding" IS NULL AND LENGTH(qt_text("content")) > ?')
    .get(CHUNK_CHAR_BUDGET).n;
  const failedJoin =
    'FROM "conversation_chunks" cc JOIN "embedding_status" es ' +
    `ON es."entityType" = 'CONVERSATION_CHUNK' AND es."entityId" = cc."id" AND es."status" = 'FAILED' ` +
    'WHERE cc."embedding" IS NULL AND EXISTS (SELECT 1 FROM "chats" ch WHERE ch."id" = cc."chatId")';
  const whisperOnly = mainDb
    .prepare(`SELECT COUNT(DISTINCT cc."id") AS n ${failedJoin} AND es."error" LIKE 'Empty input%'`)
    .get().n;
  let tokenDense = 0;
  const seen = new Set();
  for (const row of mainDb
    .prepare(`SELECT cc."id" AS id, qt_text(cc."content") AS content ${failedJoin} AND ${TOKEN_LIMIT_ERROR}`)
    .iterate()) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (exceedsChunkBudget(row.content || '')) tokenDense++;
  }
  return { oversize, whisperOnly, tokenDense };
}

function sumCounts(counts) {
  return Object.values(counts).reduce((a, n) => a + (n || 0), 0);
}

function openMountsQuietly(dataDir, pepper, readonly) {
  try {
    return openMountIndexDb(dataDir, pepper, { readonly });
  } catch {
    return null;
  }
}

// ---------- command handlers ----------

/**
 * `data`: `{ lastMaintenanceSweepAt, reapableJobs: { completed, dead },
 * closedTerminalSessions, orphanedMountIndexFiles, staleChats, staleChatDays,
 * orphanedConversationChunks, deadEmbeddingStatusRows: { MEMORY,
 * CONVERSATION_CHUNK, HELP_DOC, MOUNT_CHUNK, deletedProfiles },
 * conversationChunksToRerender: { oversize, whisperOnly, tokenDense }, note }`.
 * A count is null where its table is absent.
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

  let orphanedConversationChunks = null;
  let deadEmbeddingStatusRows = null;
  let conversationChunksToRerender = null;
  const mountsForStatus = openMountsQuietly(resolved.dataDir, pepper, true);
  try {
    orphanedConversationChunks = countOrphanedConversationChunks(mainDb);
    deadEmbeddingStatusRows = judgeDeadStatusRows(mainDb, mountsForStatus, false);
    conversationChunksToRerender = countChunksToRerender(mainDb);
  } finally {
    if (mountsForStatus) try { mountsForStatus.close(); } catch {}
    mainDb.close();
  }

  const { count: orphanedFiles, error: orphanedFilesError } = countOrphanedFiles(resolved.dataDir, pepper);
  const o = out();
  if (orphanedFilesError) {
    o.warn(
      'MOUNT_INDEX_UNREADABLE',
      `The orphaned mount-index files could not be counted: ${orphanedFilesError.message}`
    );
  }

  const data = {
    lastMaintenanceSweepAt: lastSweep,
    reapableJobs: { completed: reapableCompleted, dead: reapableDead },
    closedTerminalSessions: closedTerminals,
    orphanedMountIndexFiles: orphanedFiles,
    staleChats,
    staleChatDays,
    orphanedConversationChunks,
    deadEmbeddingStatusRows,
    conversationChunksToRerender,
    note:
      'Stale-chat asset collapse and conversation re-renders run on the server tick, not the CLI. ' +
      'staleChats and conversationChunksToRerender are informational.',
  };
  if (!o.json) {
    o.line(`Last maintenance sweep:        ${lastSweep || '(never)'}`);
    o.line(`Reapable COMPLETED jobs:       ${reapableCompleted}  (older than ${COMPLETED_JOB_RETENTION_DAYS}d)`);
    o.line(`Reapable DEAD jobs:            ${reapableDead}  (older than ${DEAD_JOB_RETENTION_DAYS}d)`);
    o.line(`Closed terminal sessions:      ${closedTerminals}  (older than ${CLOSED_TERMINAL_RETENTION_DAYS}d)`);
    const orphanedLabel = orphanedFilesError
      ? '(could not be read)'
      : orphanedFiles === null
        ? '(no mount-index db)'
        : orphanedFiles;
    o.line(`Orphaned mount-index files:    ${orphanedLabel}`);
    o.line(`Stale chats:                   ${staleChats}  (no activity for ${staleChatDays}d)`);
    o.line(`Orphaned conversation chunks:  ${orphanedConversationChunks === null ? '(no table)' : orphanedConversationChunks}  (their chat is gone)`);
    const dead = deadEmbeddingStatusRows;
    const show = (n) => (n === null ? '-' : n);
    o.line(
      `Dead embedding status rows:    ${sumCounts(dead)}  (memories ${show(dead.MEMORY)}, ` +
        `conversation chunks ${show(dead.CONVERSATION_CHUNK)}, help docs ${show(dead.HELP_DOC)}, ` +
        `mount chunks ${show(dead.MOUNT_CHUNK)}, deleted profiles ${show(dead.deletedProfiles)})`
    );
    if (conversationChunksToRerender) {
      const r = conversationChunksToRerender;
      o.line(
        `Chunks awaiting a re-render:   ${r.oversize + r.whisperOnly + r.tokenDense}  ` +
          `(oversize ${r.oversize}, whispers only ${r.whisperOnly}, token-dense ${r.tokenDense})`
      );
    }
    o.line('');
    o.line('Note: the stale-chat asset collapse and conversation re-renders run on the');
    o.line('server\'s daily tick, not from this CLI. `maintenance run --write` reaps jobs,');
    o.line('terminals, orphaned files and chunks, and dead embedding status rows.');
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
 * orphanedFiles, orphanedConversationChunks, deadEmbeddingStatusRows }`,
 * what the sweep removed. A failed sweep of orphaned mount-index files is an
 * error whose `details` is this summary with `orphanedFiles: null`.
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
    orphanedConversationChunks: 0,
    deadEmbeddingStatusRows: 0,
  };

  let mainDb;
  let mountsDb;
  let orphanSweepFailure = null;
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
    //    be absent on older instances — skip gracefully; any other failure is
    //    recorded so the rest of the run finishes and exits with an error.
    try {
      mountsDb = openMountIndexDb(resolved.dataDir, pepper, { readonly: false });
      summary.orphanedFiles = sweepOrphanedMountFiles(mountsDb);
    } catch (err) {
      if (isMissingDatabase(err)) {
        summary.orphanedFiles = 0;
      } else {
        summary.orphanedFiles = null;
        const message = `The orphaned mount-index files could not be swept: ${err.message}`;
        orphanSweepFailure = message;
        out().warn('MOUNT_INDEX_UNREADABLE', message, { text: false });
        if (mountsDb) {
          try { mountsDb.close(); } catch {}
          mountsDb = undefined;
        }
      }
    }

    // 4. Conversation chunks whose chat is gone, then the embedding status
    //    rows whose entity or profile is gone (the chunks just removed
    //    included), in one transaction. Mirrors the server sweep's steps 12–13.
    const statusTx = mainDb.transaction(() => {
      const orphans = hasTable(mainDb, 'conversation_chunks') && hasTable(mainDb, 'chats')
        ? mainDb.prepare(`DELETE FROM "conversation_chunks" ${ORPHANED_CHUNKS_WHERE}`).run().changes
        : 0;
      const dead = judgeDeadStatusRows(mainDb, mountsDb || null, true);
      return { orphans, dead: sumCounts(dead) };
    });
    const statusRes = statusTx();
    summary.orphanedConversationChunks = statusRes.orphans;
    summary.deadEmbeddingStatusRows = statusRes.dead;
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
    o.line(
      orphanSweepFailure
        ? 'Maintenance run finished, but one sweep failed:'
        : 'Maintenance run complete:'
    );
    o.line(`  Reaped COMPLETED jobs:       ${summary.completedJobs}`);
    o.line(`  Reaped DEAD jobs:            ${summary.deadJobs}`);
    o.line(`  Reaped terminal sessions:    ${summary.terminalRows}`);
    o.line(`  Removed transcript files:    ${summary.terminalTranscripts}`);
    o.line(
      `  Swept orphaned mount files:  ${summary.orphanedFiles === null ? '(failed)' : summary.orphanedFiles}`
    );
    o.line(`  Removed orphaned chunks:     ${summary.orphanedConversationChunks}`);
    o.line(`  Removed dead status rows:    ${summary.deadEmbeddingStatusRows}`);
    o.line('');
    o.line('(Stale-chat asset collapse and conversation re-renders run on the server tick, not here.)');
  }
  if (orphanSweepFailure) {
    throw new CliError('ERROR', orphanSweepFailure, { details: summary });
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
  judgeDeadStatusRows,
  countOrphanedConversationChunks,
  countChunksToRerender,
};
