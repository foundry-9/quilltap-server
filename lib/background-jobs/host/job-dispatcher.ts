/**
 * Job dispatcher (parent-side)
 *
 * Owns the claim loop: poll the `background_jobs` table on a 2 s interval,
 * claim the next pending job atomically via the repository, and post it to
 * the forked child. When the child returns a `job-result`, apply the
 * batched writes inside a single `db.transaction(...)` over the parent's
 * RW connection, then mark the job COMPLETED (or FAILED on error).
 *
 * Concurrency: a single global cap on the number of in-flight jobs of any
 * type, user-configurable via the `maxConcurrentJobs` instance setting
 * (default 4, range 1–32; read fresh each claim cycle, so changes apply within
 * ~2 s without a restart). This replaces the previous per-type caps — the
 * trade-off (a heavy job type can starve lighter ones) is documented in
 * `docs/developer/BACKGROUND_JOBS_CHILD.md`.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { getMaxConcurrentJobs } from '@/lib/instance-settings';
import type { Database } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { topicsForCompletedJob, topicsForWriteBatch } from '@/lib/realtime/job-topics';
import { getErrorMessage } from '@/lib/error-utils';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import type { BackgroundJob } from '@/lib/schemas/types';
import type { ChildJobResultMessage, ChildWritePayload } from '../ipc-types';
import { bufferedLinkDocumentKey } from '../buffered-link-id';
import { sendToChild, notifyChild } from './processor-host';
import { memoryIdsNeedingOwnerLookup, vectorStoreKeysForWrites } from './vector-store-invalidation';
import {
  partitionWrites,
  isMainPrimaryJobType,
  rewriteFolderRefs,
  isUniqueConstraintError,
  DOC_MOUNT_FOLDER_CREATE,
  type WriteDbTarget,
} from './write-partition';
import fs from 'fs';
import path from 'path';
import { normalizeLinkBlobImage, type NormalizableBlobInput } from '@/lib/mount-index/normalize-blob-image';
import { setMountChunkInvalidationListener } from '@/lib/mount-index/mount-chunk-cache';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { mergeDocumentEdit } from '@/lib/doc-edit/merge-edit';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { sha256OfString } from '@/lib/utils/sha256';
import type { ConciergeDangerDetails } from '@/lib/services/concierge-notifications/writer';

const log = logger.child({ module: 'jobs:dispatcher' });

// ============================================================================
// Tunables
// ============================================================================

const POLL_INTERVAL_MS = 2_000;
// Fallback only — the live cap is read from the `maxConcurrentJobs` instance
// setting each claim cycle (see pumpClaim). Used until the first read lands and
// whenever a read fails.
const DEFAULT_MAX_IN_FLIGHT = 4;
const MAX_WAKE_DELAY_MS = 5 * 60 * 1000;
const STUCK_JOB_CHECK_INTERVAL_MS = 5 * 60 * 1000;

// ============================================================================
// HMR-safe global state
// ============================================================================

interface DispatcherState {
  pollTimer: ReturnType<typeof setInterval> | null;
  stuckCheckTimer: ReturnType<typeof setInterval> | null;
  wakeTimer: ReturnType<typeof setTimeout> | null;
  inFlight: Map<string, BackgroundJob>;
  claiming: boolean;
  running: boolean;
  /** Last-read value of the `maxConcurrentJobs` instance setting. */
  maxInFlight: number;
  /**
   * What start-up does to the queue before anything is claimed: the orphan
   * reset, then the lane re-ranking pass. Claims wait for it to settle.
   */
  laneNormalization?: Promise<void> | null;
  /**
   * Stores whose cached chunks were dropped while a partition transaction is
   * open; the child is told once it has committed. Null outside a partition.
   */
  heldMountInvalidations?: Set<string> | null;
  /**
   * Serializes the parent's applies (see {@link applyWritesAtomically}). On
   * the shared state, not the module, so every evaluated copy of this module
   * queues behind the same chain.
   */
  applyChain?: Promise<unknown>;
  /**
   * Best-effort work a committed batch started after its apply (the
   * Commonplace mirror, the maintenance ledger and watermark, the frozen
   * archive drop). The shutdown drain waits for it ({@link settlePostCommitWork}).
   */
  postCommitWork?: Set<Promise<unknown>>;
  /** The start-up orphan reset has run in this process. */
  orphansReset?: boolean;
}

declare global {
  var __quilltapJobDispatcher: DispatcherState | undefined;
}

function getState(): DispatcherState {
  if (!globalThis.__quilltapJobDispatcher) {
    globalThis.__quilltapJobDispatcher = {
      pollTimer: null,
      stuckCheckTimer: null,
      wakeTimer: null,
      inFlight: new Map(),
      claiming: false,
      running: false,
      maxInFlight: DEFAULT_MAX_IN_FLIGHT,
      laneNormalization: null,
      applyChain: Promise.resolve(),
      postCommitWork: new Set(),
    };
  }
  const state = globalThis.__quilltapJobDispatcher;
  // A state object made by an earlier build of this module (dev hot reload)
  // lacks the newer fields.
  state.applyChain ??= Promise.resolve();
  state.postCommitWork ??= new Set();
  return state;
}

/** Keep best-effort post-commit `work` tracked until it settles. */
function trackPostCommit(work: Promise<unknown>): void {
  const pending = getState().postCommitWork!;
  pending.add(work);
  work.finally(() => pending.delete(work)).catch(() => {
    // Each hook logs its own failure; this chain only untracks it.
  });
}

/**
 * Resolve once no post-commit hook is still running, including any a hook
 * that was running started. The job host's shutdown drain awaits this before
 * the databases close.
 */
export async function settlePostCommitWork(): Promise<void> {
  const pending = getState().postCommitWork!;
  while (pending.size > 0) {
    log.debug('Waiting for post-commit work to finish', { pending: pending.size });
    await Promise.allSettled([...pending]);
  }
}

// ============================================================================
// Lifecycle
// ============================================================================

export function startDispatcher(): void {
  const state = getState();
  // The mount-chunk cache's one door (`invalidateMountPoint`) tells the job
  // child through this listener. Set on every call, not only the first, so a
  // re-evaluated copy of this module replaces its predecessor's.
  setMountChunkInvalidationListener(forwardMountInvalidationToChild);
  // Likewise for a memory edited or deleted in the parent (`dropChildMemoryIndex`).
  setMemoryIndexChildListener((characterId) => notifyChild('vectorStore', characterId));
  if (state.running) return;
  state.running = true;

  state.pollTimer = setInterval(() => {
    pumpClaim().catch(err => {
      log.error('Error in claim loop', { error: getErrorMessage(err) });
    });
  }, POLL_INTERVAL_MS);

  if (!state.stuckCheckTimer) {
    state.stuckCheckTimer = setInterval(() => {
      resetStuckJobs().catch(err => {
        log.error('Error in stuck-job sweep', { error: getErrorMessage(err) });
      });
    }, STUCK_JOB_CHECK_INTERVAL_MS);
  }

  // On the process's first start, reset any orphaned PROCESSING jobs — none
  // can legitimately be mid-flight before this process claimed anything. A
  // later start (after a crash or a deliberate stop) must not: the jobs the
  // old child was running are handed back by `abandonInFlightJobs`, and a
  // blanket reset racing that would count their attempt as failed twice.
  // pumpClaim waits for it, so it never takes a job claimed by this process
  // for an orphan and has it run twice.
  let orphansReset: Promise<void> = Promise.resolve();
  if (!state.orphansReset) {
    state.orphansReset = true;
    orphansReset = resetOrphanedJobs().catch(err => {
      log.error('Error resetting orphaned jobs at startup', { error: getErrorMessage(err) });
    });
  } else {
    log.debug('Dispatcher restarted; start-up orphan reset already done in this process');
  }

  // Re-rank rows an older build queued with a priority that is not a lane.
  // pumpClaim waits on this, so nothing is claimed in the old order. A failure
  // is logged and the dispatcher carries on.
  // Dynamic import: queue-service imports the processor, which imports this.
  state.laneNormalization = orphansReset
    .then(() => import('../queue-service'))
    .then(m => m.normalizeJobPriorities())
    .then(() => undefined)
    .catch(err => {
      log.error('Error re-ranking queued jobs into lanes at startup', { error: getErrorMessage(err) });
    });

  log.info('Dispatcher started', { pollIntervalMs: POLL_INTERVAL_MS, maxInFlight: state.maxInFlight });
}

export function stopDispatcher(): void {
  const state = getState();
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  if (state.stuckCheckTimer) { clearInterval(state.stuckCheckTimer); state.stuckCheckTimer = null; }
  if (state.wakeTimer) { clearTimeout(state.wakeTimer); state.wakeTimer = null; }
  state.running = false;
  log.info('Dispatcher stopped');
}

export function dispatcherWake(): void {
  const state = getState();
  if (!state.running) return;
  if (state.wakeTimer) { clearTimeout(state.wakeTimer); state.wakeTimer = null; }
  pumpClaim().catch(err => {
    log.error('Error in wake-triggered claim', { error: getErrorMessage(err) });
  });
}

export function getDispatcherSnapshot(): { inFlight: number; running: boolean; maxInFlight: number } {
  const state = getState();
  return { inFlight: state.inFlight.size, running: state.running, maxInFlight: state.maxInFlight };
}

// ============================================================================
// Claim loop
// ============================================================================

async function pumpClaim(): Promise<void> {
  const state = getState();
  if (!state.running || state.claiming) return;
  state.claiming = true;
  try {
    // Never rejects (startDispatcher catches); a no-op once settled.
    if (state.laneNormalization) await state.laneNormalization;

    // Refresh the global concurrency cap from the `maxConcurrentJobs` instance
    // setting before claiming. One indexed PK read per pump (every 2 s / on
    // wake / on job completion); a failure keeps the last-known value so the
    // loop never breaks on a transient DB hiccup.
    try {
      const cap = await getMaxConcurrentJobs();
      if (cap !== state.maxInFlight) {
        log.debug('Concurrency cap changed', { from: state.maxInFlight, to: cap });
        state.maxInFlight = cap;
      }
    } catch (err) {
      log.warn('Failed to read concurrency cap; keeping current', {
        current: state.maxInFlight,
        error: getErrorMessage(err),
      });
    }

    while (state.inFlight.size < state.maxInFlight) {
      const repos = getRepositories();
      const job = await repos.backgroundJobs.claimNextJob();
      if (job) {
        // PENDING -> PROCESSING: the chips and the tasks queue both read this
        // transition, so it earns a hint of its own.
        publishRealtime('jobs');
      }
      if (!job) {
        // Queue is empty — schedule a wake-up if a future retry is due.
        if (state.inFlight.size === 0) {
          const next = await repos.backgroundJobs.findNextScheduledAt();
          if (next) armWakeTimer(next);
        }
        return;
      }
      dispatchJob(job);
    }
  } finally {
    state.claiming = false;
  }
}

function dispatchJob(job: BackgroundJob): void {
  const state = getState();
  state.inFlight.set(job.id, job);
  log.info('Dispatching job to child', { jobId: job.id, type: job.type, attempts: job.attempts });
  const ok = sendToChild({ type: 'job', job });
  if (!ok) {
    // Child is gone — return the job to PENDING and let the next claim retry.
    state.inFlight.delete(job.id);
    log.warn('Child unavailable; marking job failed for retry', { jobId: job.id });
    void getRepositories().backgroundJobs.markFailed(job.id, 'Child process unavailable', job.attempts);
    publishRealtime('jobs');
  }
}

function armWakeTimer(scheduledAt: string): void {
  const state = getState();
  if (state.wakeTimer) clearTimeout(state.wakeTimer);
  const rawMs = new Date(scheduledAt).getTime() - Date.now();
  const delayMs = Math.min(Math.max(rawMs, 100), MAX_WAKE_DELAY_MS);
  state.wakeTimer = setTimeout(() => {
    state.wakeTimer = null;
    log.info('Wake timer fired for scheduled retry', { scheduledAt });
    dispatcherWake();
  }, delayMs);
  state.wakeTimer.unref?.();
}

// ============================================================================
// Job result + write applier
// ============================================================================

export async function handleChildJobResult(msg: ChildJobResultMessage): Promise<void> {
  const state = getState();
  const job = state.inFlight.get(msg.jobId);
  // The attempt the child ran: the one the dispatcher claimed (and tracked),
  // unless the message names another. A result from a different attempt than
  // the tracked one is stale; it must neither drop the live copy's tracking,
  // nor change the row, nor have its writes applied.
  const claimedAttempts = msg.attempts ?? job?.attempts;
  if (job && claimedAttempts !== undefined && claimedAttempts !== job.attempts) {
    log.warn('Result for a stale job attempt; keeping the live attempt tracked', {
      jobId: msg.jobId,
      resultAttempts: claimedAttempts,
      trackedAttempts: job.attempts,
    });
    // Nothing of a stale attempt is applied: the live attempt will bring its
    // own writes, and applying both would do the job's work twice (a second
    // autonomous-room turn). Only the staged files it left behind are cleared.
    cleanupStagingDirs(msg.writes, msg.jobId);
    return;
  }
  state.inFlight.delete(msg.jobId);

  const repos = getRepositories();

  if (!msg.ok) {
    const errorMessage = msg.error?.message ?? 'Unknown handler error';
    log.warn('Job failed in child', { jobId: msg.jobId, type: job?.type, error: errorMessage });
    // Best-effort cleanup of staged files left behind by the failed handler.
    cleanupStagingDirs(msg.writes, msg.jobId);
    await repos.backgroundJobs.markFailed(msg.jobId, errorMessage, claimedAttempts);
    await reconcileFailedAutonomousTurnIfNeeded(job, errorMessage);
    publishRealtime('jobs');
    pumpClaim().catch(err => log.error('Post-fail claim error', { error: getErrorMessage(err) }));
    return;
  }

  try {
    await applyWritesAtomically(msg.jobId, msg.writes, job?.type, chatIdOf(job));
    await repos.backgroundJobs.markCompleted(msg.jobId, claimedAttempts);
    log.info('Job completed', { jobId: msg.jobId, type: job?.type, writeCount: msg.writes.length });
    publishRealtime('jobs');
    // Entity hints for the state this job's work just changed. The handler ran
    // in the child, which owns no sockets; this is the first parent-side moment
    // at which the change is actually committed and visible.
    for (const hint of topicsForCompletedJob(job?.type, job?.payload as Record<string, unknown> | undefined)) {
      publishRealtime(hint.topic, hint.id);
    }
    // Off the result path, but tracked: they write (the vault mirror, the
    // ledger), so the shutdown drain waits for them.
    trackPostCommit(invalidateFrozenArchivesForCompletedJob(job));
    // Maintenance watermark: the counts must see the rows this batch just
    // committed, so it runs here.
    trackPostCommit(checkMaintenanceWatermarkAfterCommit(job, msg.writes));
    // A maintenance run's outcome goes into the parent's ledger only once its
    // writes have landed.
    trackPostCommit(recordMaintenanceAfterCommit(job, msg.result));
  } catch (err) {
    const errorMessage = getErrorMessage(err);
    log.error('Failed to apply child writes; marking job failed', {
      jobId: msg.jobId,
      type: job?.type,
      error: errorMessage,
    });
    cleanupStagingDirs(msg.writes, msg.jobId);
    await repos.backgroundJobs.markFailed(msg.jobId, errorMessage, claimedAttempts);
    await reconcileFailedAutonomousTurnIfNeeded(job, errorMessage);
    publishRealtime('jobs');
  }

  pumpClaim().catch(e => log.error('Post-complete claim error', { error: getErrorMessage(e) }));
}

/**
 * On terminal failure of an AUTONOMOUS_ROOM_TURN job, nudge its room out of a
 * silent `running` wedge. When a turn's buffered write-batch is rejected at
 * apply time (a tool write hits a constraint), the whole batch rolls back —
 * including the run-state transition the handler tried to write — and the
 * single-attempt job is marked DEAD, leaving the chat `running` with no turn
 * in flight. The autonomous-room service flips it to a resumable `paused`.
 *
 * Dynamic import keeps the autonomous-room service (and the queue-service it
 * pulls in) out of the dispatcher's static import graph, avoiding a cycle.
 * Best-effort and self-contained — never throws back into result handling.
 */
async function reconcileFailedAutonomousTurnIfNeeded(
  job: BackgroundJob | undefined,
  failureReason: string,
): Promise<void> {
  if (job?.type !== 'AUTONOMOUS_ROOM_TURN') return;
  try {
    const { reconcileFailedAutonomousTurn } = await import(
      '@/lib/services/chat-message/autonomous-room.service'
    );
    await reconcileFailedAutonomousTurn(
      job.payload as unknown as { chatId?: string; runId?: string } | undefined,
      failureReason,
    );
  } catch (err) {
    log.error('Autonomous-room failure reconcile failed', {
      jobId: job.id,
      error: getErrorMessage(err),
    });
  }
}

/** The chat a job worked for, when its payload names one. */
function chatIdOf(job: BackgroundJob | undefined): string | undefined {
  const chatId = (job?.payload as { chatId?: unknown } | undefined)?.chatId;
  return typeof chatId === 'string' && chatId ? chatId : undefined;
}

// Serialize apply calls. With several jobs in flight, multiple finish around
// the same time and the parent receives several `job-result` messages
// nearly simultaneously. Each tries to `BEGIN IMMEDIATE` on the same
// connection — the second one hits "cannot start a transaction within a
// transaction." Chain applies through a Promise so only one runs at a
// time; the dispatcher's claim loop still runs jobs in the child up to the
// global concurrency cap, but the parent's transaction boundary is single-file.
// The chain lives in the dispatcher's global state (`applyChain`).

async function applyWritesAtomically(
  jobId: string,
  writes: ChildWritePayload[],
  jobType: string | undefined,
  chatId: string | undefined,
): Promise<void> {
  if (writes.length === 0) return;

  // Wait for any in-progress apply to finish before we begin our own
  // transactions. Serializing the whole multi-partition apply is what makes
  // the cross-job folder reconcile race-free: the conflicting folder another
  // job created is fully committed and visible before this job's mount-index
  // transaction begins. Failures in the previous apply must not poison this
  // one, so swallow them — the dispatcher already marks each job's outcome.
  const state = getState();
  const prev = state.applyChain;
  let release: () => void = () => {};
  state.applyChain = new Promise<void>(resolve => { release = resolve; });
  try { await prev; } catch { /* previous apply's error was already handled */ }

  try {
    await applyWritesUnsafe(jobId, writes, jobType, chatId);
  } finally {
    release();
  }
}

/**
 * Apply a job's buffered writes, partitioned by target database so a failure
 * in one database can neither roll back nor leak into another.
 *
 * Each partition (main / mount-index / llm-logs) commits in its OWN
 * transaction on its OWN connection. The ordering and failure policy depends on
 * whether the job's main-DB writes are primary (see {@link isMainPrimaryJobType}
 * and the AUTONOMOUS_ROOM_TURN rationale in `write-partition.ts`):
 *
 *   - **main-primary** (autonomous turn): commit main first and authoritatively;
 *     a main failure aborts before any secondary write runs. Once main commits,
 *     secondary partitions are best-effort — a failure is rolled back, logged,
 *     and swallowed so the non-idempotent chat turn survives a dropped doc-store
 *     effect rather than being retried into a duplicate message.
 *   - **all-or-nothing** (every other, idempotent, handler): apply secondary
 *     partitions first so a secondary failure prevents the main commit (e.g.
 *     don't mark a chunk embedded if its mount-index embedding write failed),
 *     then main. Any partition failure throws → the job is marked FAILED and the
 *     existing retry path re-runs the handler.
 *
 * `chatId` is the chat the job worked for: where an edit that could not be
 * saved is reported ({@link reportRefusedDocumentWrites}).
 *
 * Exported for unit testing (`__tests__/job-dispatcher-apply.test.ts`).
 */
export async function applyWritesUnsafe(
  jobId: string,
  writes: ChildWritePayload[],
  jobType?: string,
  chatId?: string,
): Promise<void> {
  const parts = partitionWrites(writes);
  // Memory-id-keyed writes (`memories.update`) name no character; resolve
  // their owners now, while the row still exists to be read (bug 217).
  const memoryOwners = lookupMemoryOwners(memoryIdsNeedingOwnerLookup(writes), jobId);
  // Likewise the subject buckets of any digest the batch deletes, so their
  // Commonplace mirror can be refreshed once the delete has committed.
  const deletedDigestBuckets = await lookupDeletedDigestBuckets(writes, jobId);

  let documents: ReplayedDocuments;
  if (isMainPrimaryJobType(jobType)) {
    await applyPartition('main', getRawDatabase(), parts.main, jobId);
    documents = await applySecondaryBestEffort('mountIndex', getRawMountIndexDatabase(), parts.mountIndex, jobId);
    await applySecondaryBestEffort('llmLogs', getRawLLMLogsDatabase(), parts.llmLogs, jobId);
  } else {
    documents = await applyPartition('mountIndex', getRawMountIndexDatabase(), parts.mountIndex, jobId);
    await applyPartition('llmLogs', getRawLLMLogsDatabase(), parts.llmLogs, jobId);
    await applyPartition('main', getRawDatabase(), parts.main, jobId);
  }

  // After every partition commits, drop the per-job staging directory so we
  // don't accumulate empty `<dataDir>/files/.staging/<jobId>/` shells, then
  // fire cache invalidations across the whole batch. Both are idempotent and
  // safe even when a best-effort secondary partition was dropped.
  cleanupStagingDirs(writes, jobId);
  dispatchInvalidations(writes, memoryOwners);
  trackPostCommit(mirrorDeletedDigestsAfterCommit(deletedDigestBuckets, jobId));

  // The Concierge's refusal ledger: a child can buffer an increment but can
  // neither read the resulting count nor act on it, so the auto-switch check
  // runs here, where the count is authoritative. Still inside the apply chain,
  // so the flip's own writes cannot land in another job's open transaction.
  await runRefusalLedgerChecks(writes, jobId);
  await runClassifierSwitchChecks(writes, jobId);

  // Search chunks for the database documents the batch wrote: the child
  // cannot build them from a write it has only buffered. Awaited inside the
  // apply chain for the same reason as the checks above.
  await rechunkDocumentsAfterCommit(writes, documents.written, jobId);

  // Edits the parent could not put onto a document that had changed: the tool
  // told the model they were saved, so the chat is told they were not.
  await reportRefusedDocumentWrites(documents.refused, chatId, jobId);
}

/** The buffered write that stores a database document and repoints its link. */
export const DOCUMENT_CONTENT_WRITE = 'docMountFileLinks.linkDocumentContent';

/**
 * Every database document this batch wrote, once each, in first-write order.
 * Two writes to the same path (whatever the ASCII letter case, like the
 * store's own path index) are one document. Pure; exported for tests.
 */
export function documentsWrittenIn(
  writes: ChildWritePayload[],
): Array<{ mountPointId: string; relativePath: string }> {
  const documents = new Map<string, { mountPointId: string; relativePath: string }>();
  for (const w of writes) {
    if (w.method !== DOCUMENT_CONTENT_WRITE) continue;
    const input = w.args[0] as { mountPointId?: unknown; relativePath?: unknown } | null | undefined;
    if (!input || typeof input.mountPointId !== 'string' || typeof input.relativePath !== 'string') continue;
    if (!input.mountPointId || !input.relativePath) continue;
    const key = `${input.mountPointId}\u0000${foldStorePath(input.relativePath)}`;
    if (!documents.has(key)) {
      documents.set(key, { mountPointId: input.mountPointId, relativePath: input.relativePath });
    }
  }
  return [...documents.values()];
}

/**
 * Build the search chunks for every database document a committed child batch
 * wrote, then queue their embeddings and refresh each store's stats.
 *
 * A document written inside a job reaches the parent with its link at
 * `chunkCount = 0`: the child's write was only buffered, so a re-chunk there
 * would have read the revision being replaced, and both the store's writer
 * (`reindexAfterDatabaseWrite`) and the document core stand down in the
 * child. Without this pass the document stays out of semantic search and
 * character context until the store is next scanned.
 *
 * `written` holds the link each write went to. A document is indexed where its
 * link is once the batch has committed, which is another path when the job
 * moved it after writing it, and not at all when the job deleted it (#1108).
 *
 * Best-effort: the writes are already committed, so a failure here is logged
 * and never fails the job; the next scan of the store picks the document up.
 * The mount-index modules are imported dynamically to keep them out of the
 * dispatcher's static imports.
 */
async function rechunkDocumentsAfterCommit(
  writes: ChildWritePayload[],
  written: ReplayedDocuments['written'],
  jobId: string,
): Promise<void> {
  const documents = documentsWrittenIn(writes);
  if (documents.length === 0) return;
  log.debug('Child batch wrote database documents; building their chunks', {
    jobId,
    documents: documents.length,
  });
  try {
    const { reindexAfterDatabaseWrite } = await import('@/lib/mount-index/post-write-reindex');
    const { enqueueEmbeddingJobsForMountPoint } = await import('@/lib/mount-index/embedding-scheduler');
    const links = written.size > 0
      ? await getRepositories().docMountFileLinks.findByIdsWithContent([...written.keys()])
      : [];
    if (links.length < written.size) {
      log.debug('Documents the batch wrote and then deleted are not indexed', {
        jobId, deleted: written.size - links.length,
      });
    }
    const landed = new Set(written.values());
    const toIndex = [
      ...links.map(({ mountPointId, relativePath }) => ({ mountPointId, relativePath })),
      ...documents.filter(doc => !landed.has(documentAddress(doc))),
    ];
    for (const doc of toIndex) {
      // Never throws: it logs and leaves the link at chunkCount 0.
      await reindexAfterDatabaseWrite(doc.mountPointId, doc.relativePath);
    }
    for (const mountPointId of new Set([...documents, ...toIndex].map(d => d.mountPointId))) {
      await enqueueEmbeddingJobsForMountPoint(mountPointId);
      await getRepositories().docMountPoints.refreshStats(mountPointId);
    }
  } catch (err) {
    log.error('Could not finish indexing documents after a committed batch', {
      jobId,
      error: getErrorMessage(err),
    });
  }
}

/**
 * A buffered document write the parent did not save, the document having
 * changed or gone, or its path been taken; or a move it did not make.
 */
interface RefusedDocumentWrite {
  mountPointId: string;
  relativePath: string;
  /**
   * `changed`: somebody else's text is there. `gone`: nothing is (#1007).
   * `taken`: a new document found something else at its path (#1090).
   * `unmoved`: a move found something else at its destination, which is
   * `relativePath`; the document is still at `stillAt` (#1108).
   */
  reason: 'changed' | 'gone' | 'taken' | 'unmoved';
  stillAt?: string;
  /**
   * The texts that say whether the document is hidden from characters, any one
   * of them being enough: what it holds now (null when that could not be read
   * as text), the write's own when nothing is there, both for a taken path.
   */
  policyTexts: Array<string | null>;
}

/** What became of the documents a partition wrote. */
interface ReplayedDocuments {
  refused: RefusedDocumentWrite[];
  /** The link each saved write went to, with the {@link documentAddress} written to. */
  written: Map<string, string>;
}

/** The buffered write that deletes a file from a store. */
const LINK_DELETE = 'docMountFileLinks.deleteWithGC';

/** The buffered write that moves a file to another path or store. */
const LINK_MOVE = 'docMountFileLinks.moveLink';

/** The buffered `linkDocumentContent` input, as far as the replay reads it. */
interface BufferedDocumentInput {
  mountPointId: string;
  relativePath: string;
  fileType: string;
  content: string;
  expectedMtime?: number;
  mergeBase?: string | null;
  createOnly?: boolean;
  neverReplace?: boolean;
  announced?: boolean;
}

/**
 * Whether a buffered write makes a new document whose refusal must be told: one
 * that has something in it, or one a tool announced though it may be blank: a
 * copy or a document opened new (`neverReplace`, #1101), or a file written
 * empty (`announced`, #1111). Any other blank one (a plain `ensureDocument`)
 * that finds its path taken has lost nothing.
 */
function createToTellOf(input: BufferedDocumentInput | undefined): boolean {
  return input?.createOnly === true
    && (input.content !== '' || input.neverReplace === true || input.announced === true);
}

/** What the replay of a batch knows of the addresses its documents go to. */
interface BatchAddresses {
  /** The link that held each before any of the batch's writes ({@link addressesHeldBefore}). */
  before: ReadonlyMap<string, string>;
  /** `before`, and each document the batch has written since. */
  held: Set<string>;
  /** Where the batch meant to make a new document and something else was there. */
  refusedCreates: Set<string>;
  /**
   * The real link of each document the batch has written, by
   * {@link jobDocumentKey}: what the child's stand-in id for it means here
   * ({@link resolveBufferedLink}). An entry outlives a move, because the child
   * goes on seeing the file at the path it wrote, and ends with the link.
   * Never filled from a lookup by path, which could find somebody else's file.
   */
  links: Map<string, string>;
  /** {@link ReplayedDocuments.written}. */
  written: Map<string, string>;
}

type ReadCurrentText = (mountPointId: string, relativePath: string) => Promise<string | null>;

/**
 * The reader {@link applyDocumentWrite} needs, loaded before the partition's
 * transaction opens (a dynamic import inside it would yield the event loop),
 * and only for a batch that may need it. A document's text, or that of an
 * uploaded text file or a kept `.svg`, which is a blob.
 */
async function loadCurrentTextReader(writes: ChildWritePayload[]): Promise<ReadCurrentText | null> {
  const mayRead = writes.some(w => {
    if (w.method === LINK_MOVE) return bufferedLinkDocumentKey(w.args[0]) !== null;
    if (w.method !== DOCUMENT_CONTENT_WRITE) return false;
    const input = w.args[0] as BufferedDocumentInput | undefined;
    return input?.mergeBase !== undefined || createToTellOf(input);
  });
  if (!mayRead) return null;
  const { readDatabaseBlobForDocument } = await import('@/lib/mount-index/database-store');
  return async (mountPointId, relativePath) => {
    const doc = await getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, relativePath);
    if (doc) return doc.content;
    const blob = await readDatabaseBlobForDocument(mountPointId, relativePath);
    return blob && blob.source === 'blob-bytes' && !blob.notUtf8 ? blob.content : null;
  };
}

/** One document's address in a batch, letter case aside. */
function documentAddress(input: Pick<BufferedDocumentInput, 'mountPointId' | 'relativePath'>): string {
  return `${input.mountPointId}\u0000${foldStorePath(input.relativePath)}`;
}

/** The same address as the job child keys it ({@link bufferedLinkDocumentKey}). */
function jobDocumentKey(input: Pick<BufferedDocumentInput, 'mountPointId' | 'relativePath'>): string {
  return documentAddress(input).toLowerCase();
}

/**
 * The addresses, of those this batch writes a whole-file replacement or a new
 * document to, that hold a file before any of its writes is applied, with the
 * id of its link. An address that held a file, one the batch wrote included,
 * and is found empty later in the transaction was emptied by the job itself: a
 * character that files a document away and starts a new one in its place reads
 * the old one still there, the move being only buffered. In the same way, an
 * address found taken by a link that was not there before was filled by the job.
 */
async function addressesHeldBefore(writes: ChildWritePayload[]): Promise<Map<string, string>> {
  const held = new Map<string, string>();
  for (const w of writes) {
    if (w.method !== DOCUMENT_CONTENT_WRITE) continue;
    const input = w.args[0] as BufferedDocumentInput | undefined;
    if (!input || (input.mergeBase !== null && !createToTellOf(input))) continue;
    const link = await getRepositories().docMountFileLinks.findByMountPointAndPath(input.mountPointId, input.relativePath);
    if (link) held.set(documentAddress(input), link.id);
  }
  return held;
}

/** Whether text is valid JSON, which never parses to `undefined`. */
function parsesAsJson(text: string): boolean {
  return parseJsonOr<unknown>(text, undefined) !== undefined;
}

/** Whether a document with this text may be changed by a character ({@link policyFor}). */
function openToCharacters(input: BufferedDocumentInput, text: string): boolean {
  const policy = policyFor(input.relativePath, input.fileType, text);
  return policy.characterRead && policy.characterWrite;
}

/** The edit put onto the current text, or null when the two cannot both stand. */
function mergeBufferedEdit(input: BufferedDocumentInput, current: string): string | null {
  if (typeof input.mergeBase !== 'string') return null;
  // Closed to characters since the edit was made: the tool would refuse it now.
  if (openToCharacters(input, input.mergeBase) && !openToCharacters(input, current)) return null;
  const merged = mergeDocumentEdit(input.mergeBase, input.content, current);
  if (!merged.ok) return null;
  // Two clean line edits can still leave a JSON file, or the front matter
  // (the same new key added in two places), broken between them.
  if (input.relativePath.toLowerCase().endsWith('.json')
    && parsesAsJson(input.content) && parsesAsJson(current) && !parsesAsJson(merged.content)) return null;
  if (parseFrontmatter(input.content).data && parseFrontmatter(current).data
    && !parseFrontmatter(merged.content).data) return null;
  return merged.content;
}

/** What the repository answers a document write; a refusal carries no `link`. */
type DocumentWriteAnswer = {
  link?: { id?: string };
  mtimeConflict?: boolean;
  currentMtime?: number;
  pathGone?: boolean;
  pathTaken?: boolean;
} | null | undefined;

/**
 * Replay one buffered document write. The child wrote against the document as
 * it read it; the user, or another room, may have saved it since (#869). The
 * repository then answers `{ mtimeConflict }` with nothing written, and an
 * answer dropped here would lose an edit the model was told had been saved.
 *
 * So the edit is put onto the current text when the two touch different lines
 * ({@link mergeDocumentEdit}), and otherwise the document is left as it is
 * and the refusal handed back to be told. A second edit of the same document
 * in the batch was made from the first's text and carries the first's
 * timestamp; after a merge or a refusal it no longer matches either, and is
 * merged from its own base in turn.
 *
 * An edit whose document was deleted, renamed or moved meanwhile is answered
 * `{ pathGone }`. It is not written, which would bring the document back, and
 * it does not follow a move; it is refused and told (#1007). The exception is
 * a whole-file replacement of a document the job itself moved or deleted
 * earlier in the batch (`held`): that is a new file, and it is written.
 *
 * A new document whose path was taken meanwhile is answered `{ pathTaken }`,
 * and what is there is kept; the refusal is told when the document had content
 * (#1090) or was announced ({@link createToTellOf}). Later edits of it in the
 * batch were made from text that was never saved, so they are refused with it,
 * never merged into the other file. The exception, again, is the job's own
 * doing: a file it moved to the path earlier in the batch, which the child
 * could not yet see there, is written over, as the character asked. A copy, or
 * a new document from `doc_open_document`, promises never to overwrite
 * (`neverReplace`), so it is refused there too (#1101). A file the job made at
 * the path and then deleted is gone by now, and stands in the way of neither.
 *
 * Synchronous database work only: it runs inside the partition's transaction.
 */
async function applyDocumentWrite(
  w: ChildWritePayload,
  readCurrentText: ReadCurrentText | null,
  addresses: BatchAddresses,
  jobId: string,
): Promise<RefusedDocumentWrite | null> {
  const input = w.args[0] as BufferedDocumentInput;
  const where = { jobId, mountPointId: input?.mountPointId, relativePath: input?.relativePath };
  const refuseTaken = async (): Promise<RefusedDocumentWrite> => ({
    mountPointId: input.mountPointId,
    relativePath: input.relativePath,
    reason: 'taken',
    policyTexts: [
      input.content,
      readCurrentText ? await readCurrentText(input.mountPointId, input.relativePath) : null,
    ],
  });
  const save = async (write: ChildWritePayload): Promise<DocumentWriteAnswer> => {
    const answer = await applyRepositoryWrite(write) as DocumentWriteAnswer;
    if (answer?.link?.id) addresses.written.set(answer.link.id, documentAddress(input));
    return answer;
  };
  /** {@link save}, for a write that makes the document at the path the job's own. */
  const saveAsOwn = async (write: ChildWritePayload): Promise<DocumentWriteAnswer> => {
    const answer = await save(write);
    if (answer?.link?.id) addresses.links.set(jobDocumentKey(input), answer.link.id);
    return answer;
  };
  if (input?.mergeBase !== undefined && addresses.refusedCreates.has(documentAddress(input))) {
    log.warn('A buffered document edit was not saved: the new document it changed was refused', where);
    return refuseTaken();
  }

  const answer = await saveAsOwn(w);
  if (answer?.pathTaken) {
    if (!createToTellOf(input)) {
      log.debug('A buffered blank document found its path taken; nothing to write', where);
      return null;
    }
    const occupant = await getRepositories().docMountFileLinks.findByMountPointAndPath(input.mountPointId, input.relativePath);
    const jobsOwn = !!occupant && occupant.id !== addresses.before.get(documentAddress(input));
    if (jobsOwn && !input.neverReplace) {
      log.debug('The job itself put a file here; writing its new document over it', where);
      await saveAsOwn({ ...w, args: [{ ...input, createOnly: undefined }] });
      addresses.held.add(documentAddress(input));
      return null;
    }
    log.warn('A buffered new document was not saved: its path was taken meanwhile', {
      ...where, jobsOwn, neverReplace: input.neverReplace === true, blank: input.content === '',
    });
    addresses.refusedCreates.add(documentAddress(input));
    return refuseTaken();
  }
  if (!answer?.mtimeConflict && !answer?.pathGone) {
    if (input?.mountPointId && input.relativePath) addresses.held.add(documentAddress(input));
    return null;
  }

  if (answer.pathGone) {
    if (input.mergeBase === null && addresses.held.has(documentAddress(input))) {
      log.debug('The job itself moved or deleted the document here; writing the new one', where);
      await saveAsOwn({ ...w, args: [{ ...input, expectedMtime: undefined, mergeBase: undefined }] });
      return null;
    }
    log.warn('A buffered document edit was not saved: the document was deleted or moved meanwhile', where);
    return {
      mountPointId: input.mountPointId, relativePath: input.relativePath, reason: 'gone', policyTexts: [input.content],
    };
  }
  if (!readCurrentText || input.mergeBase === undefined) {
    // Not a tool's edit: a writer that asked for "only if unchanged" got it.
    log.warn('A buffered document write was refused: the document changed meanwhile', where);
    return null;
  }

  const current = await readCurrentText(input.mountPointId, input.relativePath);
  const merged = current === null ? null : mergeBufferedEdit(input, current);
  if (merged !== null) {
    if (merged === current) {
      log.debug('A buffered document edit was already in the changed document', where);
      return null;
    }
    // Not `saveAsOwn`: a merge keeps the link, so a document the job made is
    // recorded already, and any other is not the job's to delete or move.
    const again = await save({
      ...w,
      args: [{
        ...input,
        content: merged,
        contentSha256: sha256OfString(merged),
        plainTextLength: merged.length,
        fileSizeBytes: Buffer.byteLength(merged, 'utf-8'),
        // Not the child's older stamp: this revision is made now.
        lastModified: new Date().toISOString(),
        expectedMtime: answer.currentMtime,
      }],
    });
    if (!again?.mtimeConflict) {
      log.debug('Put a buffered document edit onto the document as it stands', where);
      return null;
    }
  }
  log.warn('A buffered document edit was not saved: the document changed meanwhile and the edits overlap', where);
  return { mountPointId: input.mountPointId, relativePath: input.relativePath, reason: 'changed', policyTexts: [current] };
}

/**
 * Give a buffered link delete or move the real link's id where it carries the
 * child's stand-in for a document the batch wrote (#1108). Null when that
 * document was never saved, its create having been refused: what is at the
 * path is somebody else's file, so there is nothing to delete or move.
 */
function resolveBufferedLink(w: ChildWritePayload, addresses: BatchAddresses, jobId: string): ChildWritePayload | null {
  const key = bufferedLinkDocumentKey(w.args[0]);
  if (key === null) return w;
  const linkId = addresses.links.get(key);
  if (!linkId) {
    log.warn('A buffered delete or move names a document the batch did not save; skipped', {
      jobId, method: w.method, document: key.split('\u0000'),
    });
    return null;
  }
  log.debug('Resolved a buffered delete or move to the real link', { jobId, method: w.method, linkId });
  return { ...w, args: [linkId, ...w.args.slice(1)] };
}

/**
 * Whether the move of a document the batch wrote must be left out, something
 * else having taken its destination meanwhile. Replayed, it would fail on the
 * store's path index and take every document the job wrote down with it. The
 * document stays where the job wrote it, and the refusal is told. Null when
 * the destination is free, or held by the document itself (a case-only rename).
 */
async function refuseTakenMove(
  w: ChildWritePayload,
  readCurrentText: ReadCurrentText | null,
  jobId: string,
): Promise<RefusedDocumentWrite | null> {
  const [linkId, dest] = w.args as [string, { mountPointId: string; relativePath: string }];
  const { docMountFileLinks } = getRepositories();
  const occupant = await docMountFileLinks.findByMountPointAndPath(dest.mountPointId, dest.relativePath);
  if (!occupant || occupant.id === linkId) return null;
  const link = await docMountFileLinks.findByIdWithContent(linkId);
  log.warn('A buffered move was not made: its destination was taken meanwhile', {
    jobId, linkId, from: link?.relativePath, mountPointId: dest.mountPointId, relativePath: dest.relativePath,
  });
  return {
    mountPointId: dest.mountPointId,
    relativePath: dest.relativePath,
    reason: 'unmoved',
    stillAt: link?.relativePath,
    policyTexts: [
      link && readCurrentText ? await readCurrentText(link.mountPointId, link.relativePath) : null,
      readCurrentText ? await readCurrentText(dest.mountPointId, dest.relativePath) : null,
    ],
  };
}

/**
 * Tell the job's chat, once per document, that an edit announced there was
 * not saved. A refused move is filed under its destination but is about the
 * document it left behind, so it is told apart from text refused at that same
 * path: "still at its old path" must not stand in for "not saved". A job with
 * no chat has nobody to tell, and a document hidden from characters is never
 * named in one; the refusal is in the log either way. Best-effort: the batch is
 * already committed.
 */
async function reportRefusedDocumentWrites(
  refused: RefusedDocumentWrite[],
  chatId: string | undefined,
  jobId: string,
): Promise<void> {
  if (refused.length === 0) return;
  if (!chatId) {
    log.warn('Document edits were refused in a job with no chat to tell', { jobId, documents: refused.length });
    return;
  }
  try {
    const { postLibrarianEditRefusedAnnouncement, contentHiddenFromCharacters } = await import(
      '@/lib/services/librarian-notifications/writer'
    );
    const told = new Set<string>();
    for (const { mountPointId, relativePath, reason, stillAt, policyTexts } of refused) {
      const address = documentAddress({ mountPointId, relativePath });
      const key = reason === 'unmoved' ? `${address}\u0000unmoved\u0000${stillAt ?? ''}` : address;
      if (told.has(key)) {
        log.debug('A refusal for this document was already told', { jobId, mountPointId, relativePath, reason });
        continue;
      }
      told.add(key);
      await postLibrarianEditRefusedAnnouncement({
        chatId,
        displayTitle: path.posix.basename(relativePath),
        filePath: relativePath,
        mountPoint: mountPointId,
        reason,
        ...(stillAt ? { stillAt } : {}),
        hiddenFromCharacters: policyTexts.some(text => contentHiddenFromCharacters(text ?? '', relativePath)),
      });
    }
  } catch (err) {
    log.error('Could not report refused document edits after a committed batch', {
      jobId,
      chatId,
      error: getErrorMessage(err),
    });
  }
}

/** The buffered write that records a moderation refusal on a chat. */
export const REFUSAL_LEDGER_INCREMENT = 'chats.incrementModerationRefusalCount';

/**
 * Every chat whose refusal ledger this batch incremented, once each, with the
 * last refusing provider the batch named for it (the increment's optional
 * third argument). Pure; exported for tests.
 */
export function chatsWithRecordedRefusals(
  writes: ChildWritePayload[],
): Map<string, { provider: string; modelName?: string | null } | null> {
  const chats = new Map<string, { provider: string; modelName?: string | null } | null>();
  for (const w of writes) {
    if (w.method !== REFUSAL_LEDGER_INCREMENT) continue;
    const [chatId, , refusedBy] = w.args as [unknown, unknown, unknown];
    if (typeof chatId !== 'string' || !chatId) continue;
    const who = refusedBy && typeof refusedBy === 'object' && typeof (refusedBy as { provider?: unknown }).provider === 'string'
      ? refusedBy as { provider: string; modelName?: string | null }
      : null;
    // Later increments overwrite earlier ones: the announcement names the last.
    chats.set(chatId, who ?? chats.get(chatId) ?? null);
  }
  return chats;
}

/**
 * Run the auto-switch check once per chat whose ledger a committed child batch
 * changed. Best-effort: the writes are already committed, so a failure here is
 * logged and never fails the job. The ledger module is imported dynamically to
 * keep the Concierge's service graph out of the dispatcher's static imports.
 */
async function runRefusalLedgerChecks(writes: ChildWritePayload[], jobId: string): Promise<void> {
  const chats = chatsWithRecordedRefusals(writes);
  if (chats.size === 0) return;
  log.debug('Child batch recorded moderation refusals; running the auto-switch check', {
    jobId,
    chatIds: [...chats.keys()],
  });
  try {
    const { maybeAutoSwitchAfterRefusal } = await import(
      '@/lib/services/dangerous-content/refusal-ledger'
    );
    for (const [chatId, lastRefusal] of chats) {
      await maybeAutoSwitchAfterRefusal(chatId, lastRefusal);
    }
  } catch (err) {
    log.error('Refusal-ledger auto-switch check failed after a committed batch', {
      jobId,
      error: getErrorMessage(err),
    });
  }
}

/** The buffered write that records the chat-level danger classifier's verdict. */
export const DANGER_CLASSIFICATION_WRITE = 'chats.setDangerClassification';

/**
 * Every chat this batch classified dangerous, once each, with the verdict the
 * write carried (its optional third argument; the last one wins). Pure;
 * exported for tests.
 */
export function chatsWithDangerVerdicts(
  writes: ChildWritePayload[],
): Map<string, ConciergeDangerDetails | null> {
  const chats = new Map<string, ConciergeDangerDetails | null>();
  for (const w of writes) {
    if (w.method !== DANGER_CLASSIFICATION_WRITE) continue;
    const [chatId, telemetry, verdict] = w.args as [unknown, unknown, unknown];
    if (typeof chatId !== 'string' || !chatId) continue;
    const dangerous = !!telemetry && typeof telemetry === 'object'
      && (telemetry as { isDangerousChat?: unknown }).isDangerousChat === true;
    if (!dangerous) continue;
    chats.set(chatId, verdict && typeof verdict === 'object' ? verdict as ConciergeDangerDetails : null);
  }
  return chats;
}

/**
 * Ask whether each chat a committed child batch classified dangerous should
 * move to Unmoderated — decided here, in the parent, against the chat as it
 * stands now. Best-effort like the refusal-ledger check: the batch is already
 * committed, so a failure is logged and never fails the job.
 */
async function runClassifierSwitchChecks(writes: ChildWritePayload[], jobId: string): Promise<void> {
  const chats = chatsWithDangerVerdicts(writes);
  if (chats.size === 0) return;
  log.debug('Child batch recorded a dangerous classification; running the classifier switch', {
    jobId,
    chatIds: [...chats.keys()],
  });
  try {
    const { maybeSwitchAfterClassification } = await import(
      '@/lib/services/dangerous-content/classifier-switch'
    );
    for (const [chatId, verdict] of chats) {
      await maybeSwitchAfterClassification(chatId, verdict);
    }
  } catch (err) {
    log.error('Classifier switch failed after a committed batch', {
      jobId,
      error: getErrorMessage(err),
    });
  }
}

/** The buffered write whose replay transcodes an image. */
const LINK_BLOB_CONTENT = 'docMountFileLinks.linkBlobContent';

/**
 * Do a batch's real I/O before its transaction opens. A replayed
 * `linkBlobContent` transcodes its image (sharp, off the event loop); awaited
 * inside BEGIN … COMMIT, that would let any other parent-side write on the
 * connection join the open transaction — and be rolled back with it if a
 * later write in the batch threw, after its caller was told it succeeded.
 * The normalised input is passed on with `normalizeImages: false`, so the
 * replay does not transcode again.
 */
async function preNormalizeWrites(writes: ChildWritePayload[], jobId: string): Promise<ChildWritePayload[]> {
  let normalized = 0;
  const out: ChildWritePayload[] = [];
  for (const w of writes) {
    if (w.method !== LINK_BLOB_CONTENT) {
      out.push(w);
      continue;
    }
    const input = w.args[0] as NormalizableBlobInput;
    const ready = await normalizeLinkBlobImage(input);
    out.push({ ...w, args: [{ ...ready, normalizeImages: false }, ...w.args.slice(1)] });
    normalized++;
  }
  if (normalized > 0) {
    log.debug('Pre-normalised blob writes before the partition transaction', { jobId, normalized });
  }
  return out;
}

/**
 * Development check that a transaction body never yielded to the event
 * loop. Microtasks (the async repository methods over a synchronous driver)
 * are fine; a macrotask turn means real I/O ran while the transaction was
 * open, and other writers could have joined it.
 */
function watchForEventLoopYield(): () => boolean {
  if (process.env.NODE_ENV === 'production' || typeof setImmediate !== 'function') return () => false;
  let yielded = false;
  // Left to fire on its own: setting a flag nobody reads is harmless.
  setImmediate(() => { yielded = true; });
  return () => yielded;
}

/**
 * Apply one partition's writes inside a single hand-driven transaction on the
 * given connection. Throws on any failure (after rolling the partition back and
 * undoing file renames). A no-op for an empty partition. Returns, once
 * committed, what became of the documents it wrote ({@link applyDocumentWrite}).
 *
 * We drive BEGIN/COMMIT/ROLLBACK by hand rather than using better-sqlite3's
 * `db.transaction(fn)` wrapper because the repository methods are async (the
 * database abstraction is async-first even though the underlying SQL is sync),
 * and `db.transaction` requires a synchronous body. BEGIN IMMEDIATE takes the
 * reserved lock up front so lock contention surfaces early, not mid-batch.
 */
async function applyPartition(
  partition: WriteDbTarget,
  db: Database | null,
  writes: ChildWritePayload[],
  jobId: string,
): Promise<ReplayedDocuments> {
  if (writes.length === 0) return { refused: [], written: new Map() };
  if (!db) {
    throw new Error(
      `Cannot apply ${partition} writes for job ${jobId}: database connection is not initialized`,
    );
  }

  const isMount = partition === 'mountIndex';
  // bufferedFolderId → existing folderId, populated when a concurrent folder
  // create is reconciled to an already-committed row (mount-index only).
  const folderRemap = new Map<string, string>();
  const stagedRenames: Array<{ from: string; to: string }> = [];

  // Real I/O first, so the transaction body is synchronous work only.
  writes = await preNormalizeWrites(writes, jobId);
  const readCurrentText = await loadCurrentTextReader(writes);
  const folderHasContents = await loadFolderCheck(writes);
  const refused: RefusedDocumentWrite[] = [];
  const written: ReplayedDocuments['written'] = new Map();

  db.exec('BEGIN IMMEDIATE');
  // A replayed write drops its store's cached chunks before this transaction
  // commits. Hold the word to the child until it has (or has rolled back).
  const tellChild = holdMountInvalidations();
  const yielded = watchForEventLoopYield();
  try {
    const before = isMount ? await addressesHeldBefore(writes) : new Map<string, string>();
    const addresses: BatchAddresses = {
      before, held: new Set(before.keys()), refusedCreates: new Set(), links: new Map(), written,
    };
    for (const raw of writes) {
      if (raw.method === '__finalizeFile') {
        const args = raw.args[0] as { stagingPath: string; finalPath: string };
        ensureDirSync(path.dirname(args.finalPath));
        fs.renameSync(args.stagingPath, args.finalPath);
        stagedRenames.push({ from: args.stagingPath, to: args.finalPath });
        continue;
      }

      // Redirect any folder reference an earlier same-batch create reconciled
      // to an existing folder row (no-op when nothing has been remapped).
      let w = isMount ? rewriteFolderRefs(raw, folderRemap) : raw;

      if (isMount && w.method === DOC_MOUNT_FOLDER_CREATE) {
        await applyFolderCreateIdempotent(w, folderRemap, jobId);
        continue;
      }
      if (folderHasContents && w.method === FOLDER_DELETE && await folderFilledMeanwhile(w, folderHasContents, jobId)) {
        continue;
      }

      if (w.method === DOCUMENT_CONTENT_WRITE) {
        const refusal = await applyDocumentWrite(w, readCurrentText, addresses, jobId);
        if (refusal) refused.push(refusal);
        continue;
      }
      if (w.method === LINK_DELETE || w.method === LINK_MOVE) {
        const resolved = resolveBufferedLink(w, addresses, jobId);
        if (!resolved) continue;
        if (resolved !== w && w.method === LINK_MOVE) {
          const refusal = await refuseTakenMove(resolved, readCurrentText, jobId);
          if (refusal) {
            refused.push(refusal);
            continue;
          }
        }
        w = resolved;
        if (w.method === LINK_DELETE) {
          // The link is gone from here on, whichever paths it was written at.
          for (const [key, linkId] of addresses.links) {
            if (linkId === w.args[0]) addresses.links.delete(key);
          }
        }
      }

      const result = applyRepositoryWrite(w);
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        await result;
      }
    }
    if (yielded()) {
      log.error('Partition transaction yielded to the event loop: a replayed write did real I/O inside BEGIN … COMMIT', {
        jobId,
        partition,
        methods: [...new Set(writes.map(w => w.method))],
      });
    }
    db.exec('COMMIT');
    return { refused, written };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* may already be rolled back */ }
    // Undo any file renames that completed before the throw.
    for (const r of stagedRenames.reverse()) {
      try { fs.renameSync(r.to, r.from); } catch { /* best effort */ }
    }
    throw err;
  } finally {
    tellChild();
  }
}

/**
 * Apply a secondary (non-main) partition best-effort: a failure is rolled back
 * inside {@link applyPartition}, logged, and swallowed so the already-committed
 * main partition (the chat turn) survives. Only reached for main-primary jobs.
 */
async function applySecondaryBestEffort(
  partition: WriteDbTarget,
  db: Database | null,
  writes: ChildWritePayload[],
  jobId: string,
): Promise<ReplayedDocuments> {
  if (writes.length === 0) return { refused: [], written: new Map() };
  try {
    return await applyPartition(partition, db, writes, jobId);
  } catch (err) {
    log.error('Secondary partition failed after main commit; effect dropped, chat preserved', {
      jobId,
      partition,
      writeCount: writes.length,
      error: getErrorMessage(err),
    });
    return { refused: [], written: new Map() };
  }
}

/** The buffered write that deletes a store folder's row. */
const FOLDER_DELETE = 'docMountFolders.delete';

type FolderHasContents = (mountPointId: string, folderId: string) => Promise<boolean>;

/**
 * The check {@link folderFilledMeanwhile} makes, loaded before the partition's
 * transaction opens because loading a module is real I/O. Null when the batch
 * deletes no folder.
 */
async function loadFolderCheck(writes: ChildWritePayload[]): Promise<FolderHasContents | null> {
  if (!writes.some(w => w.method === FOLDER_DELETE)) return null;
  return (await import('@/lib/mount-index/folder-paths')).folderHasContents;
}

/**
 * Whether a buffered folder delete must be left out, the folder having
 * something in it by now: a file somebody else put there during the job, or one
 * whose own move out was refused (#1110). Deleted, the folder's row would be
 * gone from under those files. Only a database-backed store is asked about: in
 * any other the directory itself was checked and removed when the tool ran.
 */
async function folderFilledMeanwhile(
  w: ChildWritePayload,
  folderHasContents: FolderHasContents,
  jobId: string,
): Promise<boolean> {
  const repos = getRepositories();
  const folder = await repos.docMountFolders.findById(w.args[0] as string);
  if (!folder) return false;
  const store = await repos.docMountPoints.findById(folder.mountPointId);
  if (store?.mountType !== 'database' || !(await folderHasContents(folder.mountPointId, folder.id))) return false;
  log.warn('A buffered folder delete was not made: the folder is no longer empty', {
    jobId, mountPointId: folder.mountPointId, folderId: folder.id, path: folder.path,
  });
  return true;
}

/**
 * Apply a `docMountFolders.create` write, tolerating the rare cross-job
 * concurrent create: if another job committed the same folder path first the
 * INSERT hits the `(mountPointId, parentId, name)` unique index. Because applies
 * are serialized (see {@link applyWritesAtomically}), that row is fully
 * committed and visible on this connection, so we resolve to it and remap the
 * discarded buffered folder id for the rest of this batch's writes. SQLite's
 * default ABORT conflict resolution rolls back only the offending statement, so
 * the surrounding transaction stays usable.
 */
async function applyFolderCreateIdempotent(
  write: ChildWritePayload,
  folderRemap: Map<string, string>,
  jobId: string,
): Promise<void> {
  try {
    const result = applyRepositoryWrite(write);
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      await result;
    }
    return; // created fresh
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;

    const data = (write.args[0] ?? {}) as { mountPointId?: unknown; path?: unknown };
    const options = (write.args[1] ?? {}) as { id?: unknown };
    const bufferedId = typeof options.id === 'string' ? options.id : undefined;

    if (typeof data.mountPointId !== 'string' || typeof data.path !== 'string') {
      throw err; // can't reconcile without the identifying (mountPointId, path)
    }

    const repos = getRepositories();
    const existing = await repos.docMountFolders.findByMountPointAndPath(data.mountPointId, data.path);
    if (!existing) throw err; // unique conflict but no matching row — surface it

    if (bufferedId && bufferedId !== existing.id) {
      folderRemap.set(bufferedId, existing.id);
    }
    log.warn('Reconciled concurrent doc-store folder create to existing folder', {
      jobId,
      mountPointId: data.mountPointId,
      path: data.path,
      bufferedId,
      existingId: existing.id,
    });
  }
}

/**
 * Corpus-wide memory jobs change what a character's frozen memory archive
 * should hold. The archive cache lives here in the parent (the context builder
 * runs here), so a sweep that ran in the child is announced at this, its
 * commit moment. Ordinary per-turn memory writes deliberately do NOT
 * invalidate — that would rebuild the archive every turn and defeat the
 * prefix cache it exists for.
 */
const JOBS_INVALIDATING_FROZEN_ARCHIVE = new Set<string>(['MEMORY_MAINTENANCE']);

/**
 * After a batch commits, let the maintenance watermark look at every character
 * the batch created memories for. Best-effort and off the result path: the
 * helper reads the settings and returns at once when maintenance and
 * consolidation are both off.
 */
async function checkMaintenanceWatermarkAfterCommit(
  job: BackgroundJob | undefined,
  writes: ChildWritePayload[],
): Promise<void> {
  try {
    const mod = await import('@/lib/memory/maintenance/triggers');
    await mod.maybeEnqueueMaintenanceAfterCommit(job?.type, writes);
  } catch (err) {
    log.debug('Maintenance watermark check skipped after job', {
      jobId: job?.id,
      error: getErrorMessage(err),
    });
  }
}

/**
 * After a MEMORY_MAINTENANCE batch commits, record the summary its handler
 * handed back in the parent's ledger (the archive invalidation, the realtime
 * hints and the mirror have their own hooks). Best-effort.
 */
async function recordMaintenanceAfterCommit(job: BackgroundJob | undefined, result: unknown): Promise<void> {
  if (job?.type !== 'MEMORY_MAINTENANCE' || !result || typeof result !== 'object') return;
  try {
    const mod = await import('@/lib/memory/maintenance/ledger');
    mod.recordMaintenanceOutcome(result as Parameters<typeof mod.recordMaintenanceOutcome>[0]);
  } catch (err) {
    log.debug('Maintenance outcome not recorded after job', {
      jobId: job.id,
      error: getErrorMessage(err),
    });
  }
}

/**
 * Before a batch commits: the holders and subjects of the digests it deletes.
 * Reads nothing when the batch deletes no memories.
 */
async function lookupDeletedDigestBuckets(
  writes: ChildWritePayload[],
  jobId: string,
): Promise<Map<string, Set<string>>> {
  try {
    const mod = await import('@/lib/memory/commonplace-mirror');
    return await mod.digestBucketsDeletedByWrites(writes);
  } catch (err) {
    log.debug('Deleted-digest lookup skipped before commit', { jobId, error: getErrorMessage(err) });
    return new Map();
  }
}

/**
 * After a batch that deleted digests commits, rewrite those buckets'
 * `Commonplace/` files from what remains, so the vault stops presenting a
 * deleted digest as canon. Best-effort and off the result path.
 */
async function mirrorDeletedDigestsAfterCommit(
  buckets: Map<string, Set<string>>,
  jobId: string,
): Promise<void> {
  if (buckets.size === 0) return;
  try {
    const mod = await import('@/lib/memory/commonplace-mirror');
    await mod.mirrorCommonplaceForDeletedDigests(buckets);
  } catch (err) {
    log.warn('Commonplace mirror after digest delete skipped', { jobId, error: getErrorMessage(err) });
  }
}

export async function invalidateFrozenArchivesForCompletedJob(job: BackgroundJob | undefined): Promise<void> {
  if (!job || !JOBS_INVALIDATING_FROZEN_ARCHIVE.has(job.type)) return;
  const payload = job.payload as Record<string, unknown> | undefined;
  if (payload?.dryRun === true) return;
  try {
    const mod = await import('@/lib/memory/recall/archive');
    const characterId = typeof payload?.characterId === 'string' ? payload.characterId : null;
    if (!characterId) return;
    mod.invalidateFrozenArchive(characterId);
    log.debug('Invalidated frozen memory archives after job', {
      jobId: job.id,
      type: job.type,
      characterId,
    });
  } catch (err) {
    log.warn('Failed to invalidate frozen memory archives after job', {
      jobId: job.id,
      error: getErrorMessage(err),
    });
  }
}

/**
 * Map memory ids to their owning character, read from the main database before
 * a batch commits. The memory rows are the only copy (the `vector_entries`
 * mirror was retired in 4.10), and a row the batch deletes is keyed by its
 * `characterArg`, so only memory-id-keyed writes to live rows need this.
 * Best-effort: a failed read resolves nothing, and says so.
 */
function lookupMemoryOwners(memoryIds: string[], jobId: string): Map<string, string> {
  const owners = new Map<string, string>();
  if (memoryIds.length === 0) return owners;
  try {
    const db = getRawDatabase();
    if (!db) return owners;
    const CHUNK = 500;
    for (let i = 0; i < memoryIds.length; i += CHUNK) {
      const chunk = memoryIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(
          `SELECT "id", "characterId" FROM "memories" WHERE "id" IN (${placeholders})`,
        )
        .all(...chunk) as Array<{ id: string; characterId: string | null }>;
      for (const row of rows) {
        if (row.characterId) owners.set(row.id, row.characterId);
      }
    }
    log.debug('Resolved memory owners for vector-store invalidation', {
      jobId,
      requested: memoryIds.length,
      resolved: owners.size,
    });
  } catch (err) {
    log.warn('Memory owner lookup for vector-store invalidation failed', {
      jobId,
      error: getErrorMessage(err),
    });
  }
  return owners;
}

function dispatchInvalidations(
  writes: ChildWritePayload[],
  memoryOwners: ReadonlyMap<string, string> = new Map(),
): void {
  // Realtime hints for whatever entities this batch touched. Separate from the
  // server-side cache invalidation below — that one is about *this* process's
  // in-memory caches, this one is about every open tab's query cache — but they
  // belong at the same moment: the writes have committed and are readable.
  for (const hint of topicsForWriteBatch(writes)) {
    publishRealtime(hint.topic, hint.id);
  }

  // Collect unique invalidation targets up front so we don't fire duplicates
  // when a single batch touches the same character repeatedly. Vector stores
  // are keyed by character; each write method's argument shape is stated once
  // in vector-store-invalidation.ts (bug 217).
  //
  // The mount-chunk cache is not handled here. The repository methods that
  // change a store's chunks drop it themselves through `invalidateMountPoint`
  // as they are replayed, and that door tells the child (see
  // `forwardMountInvalidationToChild`).
  const vectorStoreKeys = vectorStoreKeysForWrites(writes, memoryOwners);

  if (vectorStoreKeys.size === 0) return;

  // Always notify the child immediately (cheap IPC). The local-side
  // invalidation goes through dynamic `import()`, not `require()`, which
  // returned a non-namespace object in some bundler configurations.
  for (const key of vectorStoreKeys) notifyChild('vectorStore', key);

  void invalidateLocalCachesAsync(vectorStoreKeys);
}

async function invalidateLocalCachesAsync(vectorStoreKeys: Set<string>): Promise<void> {
  try {
    const { memoryIndex } = await import('@/lib/memory/index-store');
    for (const key of vectorStoreKeys) {
      try { memoryIndex.reload(key); }
      catch { /* best effort */ }
    }
  } catch { /* best effort */ }
}

/**
 * The mount-chunk cache's invalidation listener, registered by
 * {@link startDispatcher}: whatever drops a store's cached chunks in the
 * parent (an operator's delete, a sweep, a job's write being replayed) has the
 * job child drop them too. `key` is a mount point id, or the cache's
 * every-store key.
 *
 * Inside a partition transaction the forward is held: the child reads through
 * its own connection, so told before COMMIT it would reload and cache the very
 * rows it was asked to forget, and nothing would tell it again.
 */
function forwardMountInvalidationToChild(key: string): void {
  const held = getState().heldMountInvalidations;
  if (held) {
    held.add(key);
    return;
  }
  notifyChild('mountPoint', key);
}

/**
 * Start holding mount invalidations for the child; the returned function
 * sends what was held and stops holding. Applies are serialized, so one
 * partition holds at a time; a nested call leaves the release to the outer one.
 */
function holdMountInvalidations(): () => void {
  const state = getState();
  if (state.heldMountInvalidations) return () => {};
  const held = new Set<string>();
  state.heldMountInvalidations = held;
  return () => {
    state.heldMountInvalidations = null;
    for (const key of held) notifyChild('mountPoint', key);
    if (held.size > 0) {
      log.debug('Told the job child to drop cached chunks once the partition settled', { stores: held.size });
    }
  };
}

function applyRepositoryWrite(w: ChildWritePayload): unknown {
  const repos = getRepositories();
  const fn = resolveDottedMethod(repos as unknown as Record<string, unknown>, w.method);
  if (typeof fn !== 'function') {
    throw new Error(`No repository method registered for "${w.method}"`);
  }
  // May be sync or return a Promise; the caller awaits if needed.
  return fn(...w.args);
}

function resolveDottedMethod(root: Record<string, unknown>, dotted: string): unknown {
  const parts = dotted.split('.');
  let cur: unknown = root;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[parts[i]];
  }
  // Functions on classes need to be bound back to the parent object so
  // `this` is correct. Walk to the parent and return a bound copy.
  if (typeof cur === 'function' && parts.length > 1) {
    let parent: unknown = root;
    for (let i = 0; i < parts.length - 1; i++) {
      parent = (parent as Record<string, unknown>)[parts[i]];
    }
    return (cur as (...args: unknown[]) => unknown).bind(parent);
  }
  return cur;
}

function ensureDirSync(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanupStagingDirs(writes: ChildWritePayload[], jobId: string): void {
  // For now we just remove any staging directories named after this jobId.
  // The child writes files into <dataDir>/files/.staging/<jobId>/...; the
  // exact base is encoded in the args' stagingPath, so derive it from the
  // first __finalizeFile call (if any).
  for (const w of writes) {
    if (w.method !== '__finalizeFile') continue;
    const args = w.args[0] as { stagingPath: string };
    const stagingRoot = findStagingRoot(args.stagingPath, jobId);
    if (!stagingRoot) continue;
    try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* best effort */ }
    return;
  }
}

function findStagingRoot(stagingPath: string, jobId: string): string | null {
  const idx = stagingPath.indexOf(`.staging${path.sep}${jobId}`);
  if (idx < 0) return null;
  const end = idx + `.staging${path.sep}${jobId}`.length;
  return stagingPath.slice(0, end);
}

// ============================================================================
// Stuck/orphan recovery
// ============================================================================

/** The ids of the jobs the dispatcher is tracking as running in the child. */
export function getInFlightJobIds(): string[] {
  return [...getState().inFlight.keys()];
}

/**
 * Give up on jobs a child will never report back on: it exited (a crash, or a
 * stop that outlasted its drain) with them still running. Each goes back
 * through the repository's ordinary failure path on the attempt it was
 * claimed with — the same as a failed `job-result`, so attempts and backoff
 * count alike — and stops holding a claim slot. Without this the tracking
 * outlives the child: the stuck sweep skips tracked ids (#412), and a full
 * map stops the claim loop for good.
 *
 * `onlyIds` limits it to the jobs the dead child was running, for a caller
 * that runs after a new child may already have been dispatched work.
 */
export async function abandonInFlightJobs(reason: string, onlyIds?: Iterable<string>): Promise<number> {
  const state = getState();
  const wanted = onlyIds ? new Set(onlyIds) : null;
  const jobs = [...state.inFlight.values()].filter(job => !wanted || wanted.has(job.id));
  for (const job of jobs) state.inFlight.delete(job.id);
  if (jobs.length === 0) {
    log.debug('No in-flight jobs to abandon', { reason });
    return 0;
  }

  log.warn('Abandoning jobs the background-job child did not finish', {
    reason,
    jobs: jobs.map(job => ({ jobId: job.id, type: job.type, attempts: job.attempts })),
  });
  const repos = getRepositories();
  for (const job of jobs) {
    try {
      await repos.backgroundJobs.markFailed(job.id, reason, job.attempts);
    } catch (err) {
      log.error('Could not return an abandoned job to the queue', {
        jobId: job.id,
        error: getErrorMessage(err),
      });
    }
    await reconcileFailedAutonomousTurnIfNeeded(job, reason);
  }
  publishRealtime('jobs');
  return jobs.length;
}

/**
 * Put the jobs the dispatcher has in flight back in the queue as they were
 * before they were claimed: PENDING, the claim's attempt taken back, no
 * failure, no backoff, and no failure reconciliation for an autonomous turn
 * (`backgroundJobs.returnToQueue`). Only for a child the processor takes away
 * for its own reasons (a development restart for a code change); a stop, a
 * crash and shutdown use {@link abandonInFlightJobs}.
 */
export async function returnInFlightJobsToQueue(reason: string): Promise<number> {
  const state = getState();
  const jobs = [...state.inFlight.values()];
  for (const job of jobs) state.inFlight.delete(job.id);
  if (jobs.length === 0) {
    log.debug('No in-flight jobs to return to the queue', { reason });
    return 0;
  }

  log.info('Returning jobs the background-job child did not finish to the queue', {
    reason,
    jobs: jobs.map(job => ({ jobId: job.id, type: job.type, attempts: job.attempts })),
  });
  const repos = getRepositories();
  for (const job of jobs) {
    try {
      await repos.backgroundJobs.returnToQueue(job.id, job.attempts);
    } catch (err) {
      log.error('Could not return a job to the queue', {
        jobId: job.id,
        error: getErrorMessage(err),
      });
    }
  }
  publishRealtime('jobs');
  return jobs.length;
}

async function resetOrphanedJobs(): Promise<void> {
  const repos = getRepositories();
  const count = await repos.backgroundJobs.resetAllProcessingJobs();
  if (count > 0) {
    log.info('Reset orphaned PROCESSING jobs at startup', { count });
  }
}

/**
 * The 5-minute sweep for PROCESSING rows older than `timeoutMinutes`, except
 * the ones the dispatcher still tracks. Exported for the processor shim.
 */
export async function resetStuckJobs(timeoutMinutes: number = 10): Promise<number> {
  const repos = getRepositories();
  // A job the dispatcher still tracks has a live handler in the child: slow,
  // not stuck. Sweeping it would re-dispatch it and run it twice (#412).
  const inFlightIds = [...getState().inFlight.keys()];
  const count = await repos.backgroundJobs.resetStuckJobs(timeoutMinutes, inFlightIds);
  if (count > 0) {
    log.info('Reset stuck jobs', { count, timeoutMinutes, inFlight: inFlightIds.length });
  }
  return count;
}
