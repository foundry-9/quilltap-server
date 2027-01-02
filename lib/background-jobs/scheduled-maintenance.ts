/**
 * Scheduled Retention & Cleanup Maintenance
 *
 * A single parent-side daily tick that reaps data with no bearing on
 * characters, stories, or memories:
 *  1. finished background jobs (COMPLETED after a short window, DEAD after a
 *     longer one);
 *  2. superseded generated story-backgrounds & wardrobe avatars of *stale*
 *     chats (collapse down to the currently-referenced ones);
 *  3. regenerable caches of stale chats (compression cache, precompiled
 *     identity stacks, raw provider payloads, thinking traces, memory-gate
 *     debug logs) — conversation-chunk embeddings are deliberately left
 *     alone (tiny, and cold-tiering them cost semantic recall);
 *  4. orphaned store children (links/folders/documents whose mount point
 *     vanished — a pre-Bug-9 non-atomic delete, or a hand-built index);
 *  5. orphaned mount-index files (belt-and-suspenders after the collapse);
 *  6. closed terminal (Ariel) PTY sessions and their transcript files, then
 *     transcripts no row names (a chat delete cascades the rows away);
 *  7. orphaned thumbnail-cache entries whose source file is gone;
 *  8–9. the fold OTHER and episode catch-ups;
 *  10. the Built-in (TF-IDF) vocabulary drift check (`checkBuiltinRefit`);
 *  11. the running histories' daily sweeps (`enqueueDueHistorySweeps`);
 *  12. conversation chunks whose chat is gone (#699);
 *  13. embedding status rows whose entity or profile is gone
 *      (`pruneEmbeddingStatus`, the one door for that, #699);
 *  14. the conversation render/embed reconcile, the start-up self-heal run
 *      daily too, so an instance that stays up for weeks re-splits oversize
 *      and token-dense chunks and drops whisper-only ones without a restart
 *      (`reconcileConversationRendering`, #699);
 *  15. files a console composer uploaded and never sent
 *      (`sweepUnsentConsoleUploads`, #1055);
 *  16. document chunks without a vector, the start-up pass run daily too
 *      (`requeueUnembeddedChunks`).
 *
 * Content problems (an unparseable `state.json`, a Wardrobe note with no
 * types) are never "fixed" here: they are reported in The Almanack.
 *
 * ## Why parent-side, not a forked-child job
 * The asset collapse and orphan sweep bottom out in `deleteWithGC`, which opens
 * a write transaction on the raw mount-index DB. The forked job child runs
 * against a readonly connection with buffered writes and cannot do that. So
 * there is no job type, no child handler, and no queue row — this runs inline
 * on the parent (the only DB writer), like the LLM-log cleanup. (Memory
 * maintenance is the opposite case: `lib/memory/maintenance/scheduler.ts`
 * enqueues `MEMORY_MAINTENANCE` jobs that run in the child.)
 *
 * ## Dev-restart friendliness
 * These are in-process `setInterval` timers, not durable cron: "daily" means
 * "24h after process start." The startup tick is deferred by a 5-minute grace
 * and short-circuits if a successful sweep ran within the last 20h, so frequent
 * `npm run dev` restarts don't re-sweep on every boot. Unlike the memory
 * maintenance scheduler (which peeks recent job rows), this tick has no job rows, so it
 * reads/writes `lastMaintenanceSweepAt` in `instance_settings` instead. The
 * 24h interval fires regardless of the startup short-circuit.
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import {
  getLastMaintenanceSweepAt,
  setLastMaintenanceSweepAt,
} from '@/lib/instance-settings';
import { cleanupFinishedJobs } from './queue-service';
import { collapseStaleChatAssets, type StaleChatCollapseSummary } from './maintenance/collapse-stale-chat-assets';
import { collapseStaleChatCaches } from './maintenance/collapse-stale-chat-caches';
import { sweepOrphanedThumbnails } from './maintenance/sweep-orphaned-thumbnails';
import { enqueueFoldCatchups } from './maintenance/fold-catchup';
import { enqueueDueHistorySweeps } from './maintenance/history-sweeps';
import { sweepUnsentConsoleUploads, type UnsentConsoleUploadSweepResult } from './maintenance/sweep-unsent-console-uploads';
import { checkBuiltinRefit } from '@/lib/embedding/builtin-refit-policy';
import { pruneEmbeddingStatus, type EmbeddingStatusPruneResult } from '@/lib/embedding/prune-embedding-status';
import { reconcileConversationRendering } from '@/lib/startup/reconcile-conversation-rendering';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';
import type { ExtractionCursorMap } from '@/lib/schemas/memory-extraction-cursor.types';
import type { ChatMetadata } from '@/lib/schemas/types';
import {
  CLOSED_TERMINAL_RETENTION_DAYS,
  ORPHAN_TERMINAL_TRANSCRIPT_GRACE_MS,
  retentionCutoff,
} from './maintenance/retention-constants';
import { createIntervalScheduler } from './interval-scheduler';
import { getErrorMessage } from '@/lib/error-utils';
import { runOperation } from '@/lib/process/open-operations';

const moduleLogger = logger.child({ module: 'scheduled-maintenance' });

/** Default interval: run daily (24 hours) */
const DEFAULT_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Startup grace: wait this long after boot before the first tick, so the UI
 *  finishes compiling and the first page load completes before the sweep runs. */
const STARTUP_GRACE_MS = 5 * 60 * 1000;

/** Skip the initial startup tick if a successful sweep ran within this window.
 *  Prevents dev-restart thrashing. */
const RECENT_RUN_WINDOW_MS = 20 * 60 * 60 * 1000;

/** Summary returned by a single maintenance pass. */
export interface MaintenanceSweepSummary {
  jobs: { completed: number; dead: number };
  /** With what the sweep could not do, and why. */
  assets: Pick<StaleChatCollapseSummary,
    'staleChats' | 'chatsCollapsed' | 'filesDeleted' | 'chatsNotDone' | 'picturesNotJudged' | 'picturesRefused' | 'notDoneBecause'>;
  caches: {
    staleChats: number;
    chatsCollapsed: number;
    chatRowsCleared: number;
    messageRowsCleared: number;
  };
  orphanedFilesSwept: number;
  orphanedStoreChildrenSwept: { links: number; folders: number; documents: number };
  terminals: { rows: number; transcripts: number };
  orphanedTranscriptsSwept: { scanned: number; deleted: number };
  orphanedThumbnailsSwept: { scanned: number; deleted: number; unparseable: number };
  foldOtherCatchup: { enqueued: number; deferred: number };
  foldEpisodeCatchup: { enqueued: number; deferred: number };
  /** Why the Built-in (TF-IDF) vocabulary was refit this pass, if it was. */
  builtinRefit: { reason: string | null; enqueued: boolean };
  /** History sweeps queued for histories with unread source chats. */
  historySweeps: { enqueued: number; alreadyRunning: number };
  /** Conversation chunks removed because their chat is gone. */
  orphanedConversationChunks: number;
  /** Embedding status rows removed because their entity or profile is gone. */
  embeddingStatusPruned: Pick<EmbeddingStatusPruneResult, 'deadEntityRows' | 'deadProfileRows' | 'unreadable'>;
  /** Chats queued for a re-render by the render/embed reconcile. */
  conversationRenders: { incompleteChats: number; enqueued: number; reused: number };
  /** Console uploads past the age limit: how many, and what became of them. */
  unsentConsoleUploads: UnsentConsoleUploadSweepResult;
  /** Embedding jobs queued for document chunks without a vector, those left for a later pass, and stores that could not be gone through. */
  unembeddedChunks: { queued: number; heldBack: number; unreadStores: number };
  /** Sweeps that threw (and were swallowed so the rest could run). */
  failures: string[];
}

const scheduler = createIntervalScheduler({
  key: 'jobs.maintenanceScheduler',
  run: runScheduledMaintenance,
  // Run once shortly after startup, unless a sweep already completed recently
  // (dev-restart friendly). The recurring interval still fires either way.
  startup: { delayMs: STARTUP_GRACE_MS, run: runStartupMaintenanceTick },
});

/**
 * Start the daily maintenance driver.
 * @param intervalMs - How often to run (default: 24 hours)
 */
export function scheduleMaintenance(intervalMs: number = DEFAULT_MAINTENANCE_INTERVAL_MS): void {
  scheduler.start(intervalMs);
}

/** Stop the maintenance driver, the start-up run included if it has not fired yet. */
export function stopMaintenanceScheduler(): void {
  scheduler.stop();
}

/** Return true if the scheduler is currently running. */
export function isMaintenanceSchedulerRunning(): boolean {
  return scheduler.isRunning();
}

/**
 * Startup tick wrapper that short-circuits when a sweep completed within the
 * recent-run window. Keeps development restarts from re-running a full sweep
 * every time the server comes up.
 */
async function runStartupMaintenanceTick(): Promise<void> {
  try {
    const lastSweep = await getLastMaintenanceSweepAt();
    if (lastSweep && Date.now() - lastSweep.getTime() < RECENT_RUN_WINDOW_MS) {
      moduleLogger.info('Skipping startup maintenance tick — recent sweep already completed', {
        lastMaintenanceSweepAt: lastSweep.toISOString(),
      });
      return;
    }
  } catch (error) {
    moduleLogger.warn('Recent-run check failed; running startup maintenance tick anyway', {
      error: getErrorMessage(error),
    });
  }
  await runScheduledMaintenance();
}

/**
 * Run one sweep and record its result through `apply`. A throw is swallowed —
 * logged under `warnMessage` and pushed onto `summary.failures` as `key` — so
 * a failing sweep can never abort the ones after it. A report of a held event
 * loop names the sweep by `key`, beside the scheduler's run.
 */
async function runSweep<T>(
  summary: MaintenanceSweepSummary,
  key: string,
  warnMessage: string,
  sweep: () => Promise<T>,
  apply: (result: T) => void,
): Promise<void> {
  try {
    apply(await runOperation(`maintenance: ${key}`, sweep));
  } catch (error) {
    summary.failures.push(key);
    moduleLogger.warn(warnMessage, {
      error: getErrorMessage(error),
    });
  }
}

/**
 * One maintenance pass. Each sweep is run in order and independently
 * try/caught (see {@link runSweep}), so a failure in one cannot abort the rest. The
 * `lastMaintenanceSweepAt` timestamp is recorded at the end (the tick ran) so
 * the startup short-circuit works across dev restarts.
 */
export async function runScheduledMaintenance(): Promise<MaintenanceSweepSummary> {
  moduleLogger.info('Starting scheduled maintenance pass');

  const summary: MaintenanceSweepSummary = {
    jobs: { completed: 0, dead: 0 },
    assets: {
      staleChats: 0, chatsCollapsed: 0, filesDeleted: 0, chatsNotDone: 0, picturesNotJudged: 0, picturesRefused: 0, notDoneBecause: [],
    },
    caches: {
      staleChats: 0,
      chatsCollapsed: 0,
      chatRowsCleared: 0,
      messageRowsCleared: 0,
    },
    orphanedFilesSwept: 0,
    orphanedStoreChildrenSwept: { links: 0, folders: 0, documents: 0 },
    terminals: { rows: 0, transcripts: 0 },
    orphanedTranscriptsSwept: { scanned: 0, deleted: 0 },
    orphanedThumbnailsSwept: { scanned: 0, deleted: 0, unparseable: 0 },
    foldOtherCatchup: { enqueued: 0, deferred: 0 },
    foldEpisodeCatchup: { enqueued: 0, deferred: 0 },
    builtinRefit: { reason: null, enqueued: false },
    historySweeps: { enqueued: 0, alreadyRunning: 0 },
    orphanedConversationChunks: 0,
    embeddingStatusPruned: {
      deadEntityRows: { MOUNT_CHUNK: 0, MEMORY: 0, CONVERSATION_CHUNK: 0, HELP_DOC: 0 },
      deadProfileRows: 0,
      unreadable: [],
    },
    conversationRenders: { incompleteChats: 0, enqueued: 0, reused: 0 },
    unsentConsoleUploads: { due: 0, deleted: 0, kept: 0 },
    unembeddedChunks: { queued: 0, heldBack: 0, unreadStores: 0 },
    failures: [],
  };

  // 1. Finished background jobs (COMPLETED short window, DEAD longer window).
  await runSweep(summary, 'jobs', 'Job cleanup sweep failed — continuing',
    () => cleanupFinishedJobs(),
    (result) => { summary.jobs = result; });

  // 2. Stale-chat asset collapse.
  await runSweep(summary, 'assets', 'Stale-chat asset collapse failed — continuing',
    () => collapseStaleChatAssets(),
    (result) => {
      summary.assets = {
        staleChats: result.staleChats,
        chatsCollapsed: result.chatsCollapsed,
        filesDeleted: result.filesDeleted,
        chatsNotDone: result.chatsNotDone,
        picturesNotJudged: result.picturesNotJudged,
        picturesRefused: result.picturesRefused,
        notDoneBecause: result.notDoneBecause,
      };
    });

  // 3. Stale-chat cache collapse.
  await runSweep(summary, 'caches', 'Stale-chat cache collapse failed — continuing',
    () => collapseStaleChatCaches(),
    (result) => {
      summary.caches = {
        staleChats: result.staleChats,
        chatsCollapsed: result.chatsCollapsed,
        chatRowsCleared: result.chatRowsCleared,
        messageRowsCleared: result.messageRowsCleared,
      };
    });

  // 4. Orphaned store children — links/folders/documents whose mount point
  //    vanished (a pre-Bug-9 non-atomic delete, or a hand-built index). Run
  //    BEFORE the orphaned-file sweep so a reaped link can drop its file too.
  await runSweep(summary, 'orphan-store-children', 'Orphaned store-children sweep failed — continuing',
    () => getRepositories().docMountFileLinks.sweepOrphanedStoreChildren(),
    (result) => { summary.orphanedStoreChildrenSwept = result; });

  // 5. Orphaned mount-index files — run AFTER the collapse to mop up stragglers.
  await runSweep(summary, 'orphans', 'Orphaned-file sweep failed — continuing',
    () => getRepositories().docMountFileLinks.sweepOrphanedFiles(),
    (result) => { summary.orphanedFilesSwept = result; });

  // 6. Closed terminal sessions + transcript files.
  await runSweep(summary, 'terminals', 'Terminal-session cleanup failed — continuing',
    () => getRepositories().terminalSessions.cleanupClosedSessions(
      retentionCutoff(CLOSED_TERMINAL_RETENTION_DAYS),
    ),
    (result) => { summary.terminals = result; });

  // 6b. Transcripts no row names. Chat deletes cascade `terminal_sessions`
  //     away without touching the files, so step 6 can never see them. A live
  //     PTY whose row went with its chat is spared.
  await runSweep(summary, 'orphan-transcripts', 'Orphaned-transcript sweep failed — continuing',
    async () => {
      const { ptyManager } = await import('@/lib/terminal/pty-manager');
      return getRepositories().terminalSessions.sweepOrphanedTranscripts({
        isLive: (id) => ptyManager.get(id) !== undefined,
        graceMs: ORPHAN_TERMINAL_TRANSCRIPT_GRACE_MS,
      });
    },
    (result) => { summary.orphanedTranscriptsSwept = result; });

  // 7. Orphaned thumbnail-cache entries whose source file is gone (derived,
  //    regenerated on demand, so deletion is always safe).
  await runSweep(summary, 'orphan-thumbnails', 'Orphaned-thumbnail sweep failed — continuing',
    () => sweepOrphanedThumbnails(),
    (result) => { summary.orphanedThumbnailsSwept = result; });

  // Steps 8 and 9 select from the same chat list and cursor table; read each
  // once for both. A failed read leaves each catch-up to read its own.
  let catchupChats: ChatMetadata[] | undefined;
  let catchupCursors: Map<string, ExtractionCursorMap> | undefined;
  try {
    catchupChats = await getRepositories().chats.findAll();
    catchupCursors = await getRepositories().memoryExtractionCursors.findAllByChat();
  } catch (error) {
    moduleLogger.warn('Could not list chats for the fold catch-ups; each will read its own', {
      error: getErrorMessage(error),
    });
  }

  // 8. Fold-grain OTHER catch-up: enqueue a MEMORY_EXTRACTION job for each chat
  //    idle > 2 h whose tail is past its other-fold cursor (short chats never fold).
  await runSweep(summary, 'fold-other-catchup', 'Fold-grain OTHER catch-up failed — continuing',
    () => enqueueFoldCatchups('other-fold', { chats: catchupChats, cursors: catchupCursors }),
    (result) => { summary.foldOtherCatchup = result; });

  // 9. Fold episode catch-up: enqueue a MEMORY_EXTRACTION job for each chat
  //    idle > 2 h whose episode-fold cursor is behind its fold boundary, so a
  //    capped backlog drains without waiting for more folds (bug 232).
  await runSweep(summary, 'fold-episode-catchup', 'Fold episode catch-up failed — continuing',
    () => enqueueFoldCatchups('episode-fold', { chats: catchupChats, cursors: catchupCursors }),
    (result) => { summary.foldEpisodeCatchup = result; });

  // 10. Built-in (TF-IDF) vocabulary drift: AUTO memories never ask for a
  //     refit themselves, so the pass checks whether the corpus has outgrown
  //     the vocabulary (no-op on neural defaults).
  await runSweep(summary, 'builtin-refit', 'TF-IDF refit check failed — continuing',
    () => checkBuiltinRefit(),
    (result) => { summary.builtinRefit = { reason: result.reason, enqueued: result.enqueued }; });

  // 11. Running histories: one HISTORY_SWEEP job per history with unread,
  //     quiet source chats; the drafting runs in the job child.
  await runSweep(summary, 'history-sweeps', 'History sweep step failed — continuing',
    () => enqueueDueHistorySweeps(),
    (result) => { summary.historySweeps = result; });

  // 12. Conversation chunks whose chat is gone (a chat delete that did not
  //     reach them). Before the prune, which then collects their status rows.
  await runSweep(summary, 'orphan-conversation-chunks', 'Orphaned conversation-chunk sweep failed — continuing',
    () => getRepositories().conversationChunks.deleteOrphaned(),
    (result) => { summary.orphanedConversationChunks = result; });

  // 13. Embedding status rows of every entity type whose entity is gone, and
  //     of deleted profiles, so a profile's pending and failed counts mean
  //     something. An unreadable owning table deletes nothing of its type.
  await runSweep(summary, 'embedding-status-prune', 'Embedding status prune failed — continuing',
    () => pruneEmbeddingStatus(),
    (result) => { summary.embeddingStatusPruned = result; });

  // 14. Conversation render/embed reconcile: queue a re-render (backfill lane)
  //     for every chat with an oversize, token-dense or whisper-only chunk, or
  //     one never rendered or embedded. Self-limiting; a no-op when healthy.
  await runSweep(summary, 'conversation-render-reconcile', 'Conversation render reconcile failed — continuing',
    () => reconcileConversationRendering(),
    (result) => {
      summary.conversationRenders = {
        incompleteChats: result.incompleteChats,
        enqueued: result.enqueued,
        reused: result.reused,
      };
    });

  // 15. Console uploads (Brahma/, Calliope/) no message names, past the age
  //     limit. Only files the composer's own upload marked, so a file the
  //     person put in those folders is never touched.
  await runSweep(summary, 'unsent-console-uploads', 'Unsent console upload sweep failed — continuing',
    () => sweepUnsentConsoleUploads(),
    (result) => { summary.unsentConsoleUploads = result; });

  // 16. Document chunks without a vector: one whose job was lost, or gave up
  //     while the provider was down, in a store nothing has written to since.
  await runSweep(summary, 'unembedded-chunks', 'Requeue of document chunks without a vector failed — continuing',
    () => requeueUnembeddedChunks({ act: true }),
    (result) => { summary.unembeddedChunks = { queued: result.queued, heldBack: result.heldBack, unreadStores: result.unread.length }; });

  try {
    await setLastMaintenanceSweepAt();
  } catch (error) {
    moduleLogger.warn('Failed to record lastMaintenanceSweepAt', {
      error: getErrorMessage(error),
    });
  }

  moduleLogger.info('Scheduled maintenance pass complete', summary);
  return summary;
}
