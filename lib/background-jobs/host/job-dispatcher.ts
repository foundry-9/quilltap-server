/**
 * Job dispatcher (parent-side)
 *
 * Owns the claim loop: poll the `background_jobs` table on a 2 s interval,
 * claim the next pending job atomically via the repository, and post it to
 * the forked child. When the child returns a `job-result`, mark the job
 * COMPLETED and apply its writes in one transaction on the main database: a
 * job that no longer holds its row has nothing applied. A failure undoes the
 * completion as well, and the job is marked FAILED. A job of a type that runs
 * in the server is claimed by the same loop and handed to `server-runner.ts`.
 *
 * Concurrency: jobs in the server have caps of their own (`SERVER_JOB_CAPS`).
 * For those in the child there is a single global cap on the number of in-flight jobs of any
 * type, user-configurable via the `maxConcurrentJobs` instance setting
 * (default 4, range 1–32; read fresh each claim cycle, so changes apply within
 * ~2 s without a restart). This replaces the previous per-type caps — the
 * trade-off (a heavy job type can starve lighter ones) is documented in
 * `docs/developer/BACKGROUND_JOBS_CHILD.md`.
 */

import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getMaxConcurrentJobs } from '@/lib/instance-settings';
import type { Database } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { holdRealtimeWhile, publishRealtime } from '@/lib/realtime/bus';
import { topicsForCompletedJob, topicsForWriteBatch } from '@/lib/realtime/job-topics';
import { classifyDatabaseError } from '@/lib/database/sqlite-errors';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { changesLeftOut, shutStoresAmong, shutStoresOfBatch, type LeftOutChanges } from './shut-stores';
import { runOperation } from '@/lib/process/open-operations';
import { mayRunsBegin } from '@/lib/process/stoppable-runs';
import { whileDigestsChange, type OweCommonplaceFiles } from '@/lib/memory/commonplace-owed';
import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { nextEventLoopTurn, outsideConnectionTurn, withConnectionTurn } from '@/lib/database/connection-turn';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';
import type { BackgroundJob, BackgroundJobType } from '@/lib/schemas/types';
import type { ToolCallMark } from '@/lib/process/tool-call';
import type { ChildAlwaysWriteMessage, ChildJobResultMessage, ChildWritePayload } from '../ipc-types';
import { travelsAtOnce } from '@/lib/repositories/method-classification';
import { bufferedLinkDocumentKey } from '../buffered-link-id';
import { claimRules } from '../claim-rules';
import { definitionOf, JOB_DEFINITIONS, type AfterCommitHookName, type TerminalFailureHookName } from '../definitions';
import { sendToChild, notifyChild } from './processor-host';
import { beginServerClaim, claimableServerTypes, serverJobs, startServerJob, type ServerJobEnd, type ServerJobQueue } from './server-runner';
import { charactersLosingMemories, memoryIdsNeedingOwnerLookup, vectorStoreKeysForWrites } from './vector-store-invalidation';
import {
  classifyWriteTarget,
  partitionWrites,
  isMainPrimaryJobType,
  rewriteFolderRefs,
  isUniqueConstraintError,
  DOC_MOUNT_FOLDER_CREATE,
  type WriteDbTarget,
} from './write-partition';
import path from 'path';
import { normalizeLinkBlobImage, type NormalizableBlobInput } from '@/lib/mount-index/normalize-blob-image';
import { setMountChunkInvalidationListener } from '@/lib/mount-index/mount-chunk-cache';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { setFrozenArchiveChildListener } from '@/lib/memory/recall/child-archive';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import type { DeletedLink, MovedFileOrigin, RemovedFileOrigin } from '@/lib/database/repositories/doc-mount-file-links.repository';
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
/** How long {@link handBackWhenAsked} does nothing after a pass that left a hand-back owed. */
const HAND_BACK_PAUSE_MS = 60_000;

// ============================================================================
// HMR-safe global state
// ============================================================================

interface DispatcherState {
  pollTimer: ReturnType<typeof setInterval> | null;
  stuckCheckTimer: ReturnType<typeof setInterval> | null;
  wakeTimer: ReturnType<typeof setTimeout> | null;
  /** The jobs the child runs. Those of the server are `server-runner.ts`'s, so nothing that is done for a lost child reaches them. */
  inFlight: Map<string, BackgroundJob>;
  /**
   * The jobs whose result has arrived and whose outcome is not recorded yet:
   * their writes may be waiting behind another job's. No longer in flight, not
   * stuck ({@link resetStuckJobs}), and still in the way of the next job of
   * their subject ({@link subjectHolders}).
   */
  settling?: Map<string, BackgroundJob>;
  /** Whether there is a child to send a job to. Not set: there is one. */
  childIsThere?: () => boolean;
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
  /**
   * The hand-backs that could not be written, by claim ({@link claimKey}): each
   * is made again by {@link handBackAgain}. A new claim takes its entry out.
   */
  handBacksOwed?: Map<string, () => Promise<unknown>>;
  /** The pass of {@link handBackAgain} under way; whoever asks meanwhile shares it. */
  handingBack?: Promise<void> | null;
  /** When a pass last ended with a hand-back still owed, by `performance.now()`. */
  handBackFailedAt?: number | null;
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
      settling: new Map(),
      handBacksOwed: new Map(),
    };
  }
  const state = globalThis.__quilltapJobDispatcher;
  // A state object made by an earlier build of this module (dev hot reload)
  // lacks the newer fields.
  state.applyChain ??= Promise.resolve();
  state.postCommitWork ??= new Set();
  if (!(state.settling instanceof Map)) state.settling = new Map();
  state.handBacksOwed ??= new Map();
  return state;
}

/**
 * Start best-effort post-commit work and keep it tracked until it settles. It
 * does real I/O, so it holds no turn on the connection; it begins in an
 * event-loop turn of its own instead, and so never between two awaits of
 * another job's apply. `what` is a fixed name: it marks the work open, once it
 * has begun, for a report of a held event loop.
 */
function trackPostCommit(what: string, start: () => Promise<unknown>): void {
  const pending = getState().postCommitWork!;
  const work = nextEventLoopTurn().then(() => runOperation(`after a job: ${what}`, start));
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

/**
 * The one door for the dispatcher's own changes to the job queue (a claim, a
 * completion, a failure, a hand-back, a sweep, the re-ranking at start-up) and
 * for the pause of a room whose turn failed. Each takes the main connection's
 * turn, so none lands in the transaction another job's writes are being applied
 * in and is undone with it: a claim undone that way was made again while the
 * child was running the job, which then ran twice. A write that has to wait is
 * made late, never left out.
 *
 * It never joins a turn its caller holds. A replayed write can wake the claim
 * loop from inside an open partition, and that claim has to wait too.
 *
 * One completion is made elsewhere: that of a job with writes is part of their
 * transaction ({@link applyUnderClaim}), which holds the same turn.
 *
 * What {@link applyUnderClaim} awaits after its partitions have committed
 * takes no turn. It is kept out of every other transaction that is held open
 * around awaited calls by the apply chain ({@link inApplyChain}), which is
 * released only after it, and which another job's results and an overwriting
 * import both wait for. Such a write stays inside the chain, or takes a turn.
 * Work it only starts, through {@link trackPostCommit} (the digest mirror), is
 * not held by the chain and takes no turn; it begins in an event-loop turn of
 * its own.
 */
function inQueueTurn<R>(who: string, work: () => Promise<R>): Promise<R> {
  return outsideConnectionTurn(() => withConnectionTurn('main', `job queue: ${who}`, work));
}

/** The name applying a job's writes is marked open under: the job's type, and never its id. */
const applyLabel = (jobType: string | undefined): string => `apply job writes: ${jobType ?? 'unknown'}`;

// ============================================================================
// Lifecycle
// ============================================================================

/**
 * Start claiming. `childIsThere` answers whether a job could be sent now;
 * nothing is claimed while it says no, since a claim spends an attempt.
 */
export function startDispatcher(childIsThere?: () => boolean): void {
  const state = getState();
  if (childIsThere) state.childIsThere = childIsThere;
  // The mount-chunk cache's one door (`invalidateMountPoint`) tells the job
  // child through this listener. Set on every call, not only the first, so a
  // re-evaluated copy of this module replaces its predecessor's.
  setMountChunkInvalidationListener(forwardMountInvalidationToChild);
  // Likewise for a memory edited or deleted in the parent (`dropChildMemoryIndex`).
  setMemoryIndexChildListener((characterId) => notifyChild('vectorStore', characterId));
  // And for the frozen archives of its autonomous rooms (`invalidateFrozenArchive`).
  setFrozenArchiveChildListener((characterId) => notifyChild('frozenArchive', characterId));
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
    // Not a reset: jobs may still be in flight (a child that has exited and not
    // closed), settling, or running in the server.
    orphansReset = handBackAgain();
  }

  // Re-rank rows an older build queued with a priority that is not a lane.
  // pumpClaim waits on this, so nothing is claimed in the old order. A failure
  // is logged and the dispatcher carries on.
  // Dynamic import: queue-service imports the processor, which imports this.
  state.laneNormalization = orphansReset
    .then(() => import('../queue-service'))
    .then(m => inQueueTurn('re-rank waiting jobs', () => m.normalizeJobPriorities()))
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

/** Whether a claim may be made now. Asked again after every wait of the claim loop. */
function mayClaim(state: DispatcherState): boolean {
  return state.running && (state.childIsThere?.() ?? true);
}

/**
 * The jobs whose subject is taken: those either process runs, and those whose
 * result is not recorded yet. The next job of the subject must see what they wrote, and
 * must be applied after them.
 */
function subjectHolders(state: DispatcherState): BackgroundJob[] {
  return [...state.inFlight.values(), ...state.settling!.values(), ...serverJobs()];
}

const CHILD_TYPES = (Object.keys(JOB_DEFINITIONS) as BackgroundJobType[]).filter(type => JOB_DEFINITIONS[type].runsIn === 'child');

/** The types a job may be claimed of now: those whose process, or whose pool in the server, has a free slot. */
function claimableTypes(state: DispatcherState): BackgroundJobType[] {
  return [...(state.inFlight.size < state.maxInFlight ? CHILD_TYPES : []), ...claimableServerTypes()];
}

async function pumpClaim(): Promise<void> {
  const state = getState();
  if (!state.running || state.claiming) return;
  state.claiming = true;
  try {
    // Never rejects (startDispatcher catches); a no-op once settled.
    if (state.laneNormalization) await state.laneNormalization;
    if (!mayClaim(state)) {
      log.debug('Nothing claimed: the dispatcher was stopped, or there is no child', { running: state.running });
      return;
    }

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

    while (claimableTypes(state).length > 0) {
      const repos = getRepositories();
      let claimIsOver = () => {};
      try {
        // The turn may have to wait for a job's writes to be applied, and the
        // dispatcher may be stopped meanwhile: a claim made then would find no child.
        // The rules are made inside it for the same reason: a job may have ended,
        // or been handed back, while this waited.
        const job = await inQueueTurn('claim', async () => {
          const types = mayClaim(state) ? claimableTypes(state) : [];
          if (types.length === 0) return null;
          if (types.some(type => JOB_DEFINITIONS[type].runsIn === 'server')) claimIsOver = beginServerClaim();
          const claimed = await repos.backgroundJobs.claimNextJob(claimRules(types, subjectHolders(state), () => publishRealtime('jobs')));
          // In the claim's own turn, so that no hand-back of an earlier claim reaches this one.
          if (claimed) state.handBacksOwed!.delete(claimKey(claimed.id, claimed.attempts));
          return claimed;
        });
        if (!job && !mayClaim(state)) {
          log.debug('Dispatcher stopped, or its child gone, before the next claim; nothing claimed', { running: state.running });
          return;
        }
        if (job) {
          // PENDING -> PROCESSING: the chips and the tasks queue both read this
          // transition, so it earns a hint of its own.
          publishRealtime('jobs');
        }
        if (!job) {
          // Nothing may run now — schedule a wake-up if a future retry is due.
          // Not while a job runs in either process, nor while a lock lets none
          // begin: one that is due and has to wait would be woken for again and again.
          if (state.inFlight.size === 0 && serverJobs().length === 0 && mayRunsBegin()) {
            const next = await repos.backgroundJobs.findNextScheduledAt();
            if (next && state.running) armWakeTimer(next);
          }
          return;
        }
        dispatchJob(job);
      } finally {
        claimIsOver();
      }
    }
  } finally {
    state.claiming = false;
  }
}

const SERVER_JOB_QUEUE: ServerJobQueue = { recordEnd: recordServerJobEnd, fail: failServerJobs, wake: dispatcherWake };

function dispatchJob(job: BackgroundJob): void {
  if (definitionOf(job.type)?.runsIn === 'server') {
    startServerJob(job, SERVER_JOB_QUEUE);
    return;
  }
  const state = getState();
  state.inFlight.set(job.id, job);
  log.info('Dispatching job to child', { jobId: job.id, type: job.type, attempts: job.attempts });
  const ok = sendToChild({ type: 'job', job });
  if (!ok) {
    // Child is gone — return the job to PENDING and let the next claim retry.
    state.inFlight.delete(job.id);
    log.warn('Child unavailable; marking job failed for retry', { jobId: job.id });
    inQueueTurn('fail', () =>
      handBackRow(claimKey(job.id, job.attempts), () => getRepositories().backgroundJobs.markFailed(job.id, 'Child process unavailable', job.attempts)))
      .catch(err => {
        log.error('Could not return a job to the queue after the child had gone', {
          jobId: job.id,
          error: getErrorMessage(err),
        });
      })
      .finally(() => publishRealtime('jobs'));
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

/**
 * Thrown out of an apply when the job no longer holds the row it was claimed
 * by: it was handed back, deleted, or claimed again. Nothing was applied, and
 * no failure is recorded, because the row belongs to somebody else.
 */
class ClaimLostError extends Error {
  constructor(jobId: string) {
    super(`Job ${jobId} no longer holds its row; nothing it wrote was applied`);
    this.name = 'ClaimLostError';
  }
}

export async function handleChildJobResult(msg: ChildJobResultMessage): Promise<void> {
  const state = getState();
  const job = state.inFlight.get(msg.jobId);
  // The attempt the child ran: the one the dispatcher claimed (and tracked),
  // unless the message names another. A result from a different attempt than
  // the tracked one is stale; it must neither drop the live copy's tracking,
  // nor change the row, nor have its writes applied.
  const claimedAttempts = msg.attempts ?? job?.attempts;
  if (claimedAttempts === undefined) {
    // Nobody tracks the job, and the row may be running another attempt by now.
    log.warn('Result of a job nobody tracks names no attempt; nothing of it is applied', { jobId: msg.jobId, ok: msg.ok });
    return;
  }
  if (job && claimedAttempts !== job.attempts) {
    log.warn('Result for a stale job attempt; keeping the live attempt tracked', {
      jobId: msg.jobId,
      resultAttempts: claimedAttempts,
      trackedAttempts: job.attempts,
    });
    // Nothing of a stale attempt is applied: the live attempt will bring its
    // own writes, and applying both would do the job's work twice (a second
    // autonomous-room turn).
    return;
  }
  state.inFlight.delete(msg.jobId);
  if (job) state.settling!.set(msg.jobId, job);
  try {
    await settleJobResult(msg, job, claimedAttempts);
  } finally {
    if (job) state.settling!.delete(msg.jobId);
  }
  // Only now: while the job was settling, the next one of its subject had to wait.
  pumpClaim().catch(err => log.error('Claim error after a job ended', { error: getErrorMessage(err) }));
}

/**
 * Record how a job in the server ended. Its writes have landed already, so
 * there is no batch. One that never began goes back as it was, with its attempt.
 */
async function recordServerJobEnd(job: BackgroundJob, end: ServerJobEnd): Promise<void> {
  if (end.kind === 'not-begun') {
    log.info('Returning a job to the queue: the instance was locked before it began', { jobId: job.id, type: job.type });
    await putBack([job]);
    return;
  }
  await settleJobResult({
    jobId: job.id,
    ok: end.kind === 'done',
    writes: [],
    ...(end.kind === 'failed' ? { error: { message: end.error } } : {}),
  }, job, job.attempts);
}

/** Record how a job ended, on the attempt it was claimed with, and apply what it wrote. */
async function settleJobResult(
  msg: Omit<ChildJobResultMessage, 'type'>,
  job: BackgroundJob | undefined,
  claimedAttempts: number,
): Promise<void> {
  const repos = getRepositories();

  if (!msg.ok) {
    const errorMessage = msg.error?.message ?? 'Unknown handler error';
    log.warn('Job failed', { jobId: msg.jobId, type: job?.type, error: errorMessage });
    await inQueueTurn('fail', () => handBackRow(claimKey(msg.jobId, claimedAttempts), () => repos.backgroundJobs.markFailed(msg.jobId, errorMessage, claimedAttempts)));
    await runTerminalFailureHooks(job, errorMessage);
    publishRealtime('jobs');
    return;
  }

  try {
    await applyWritesAtomically(
      msg.jobId, msg.writes, job?.type, chatIdOf(job),
      async () => (await repos.backgroundJobs.markCompleted(msg.jobId, claimedAttempts)) !== null,
    );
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
    if (job) {
      for (const name of definitionOf(job.type)?.hooks?.afterCommit ?? []) {
        const hook = AFTER_COMMIT_HOOKS[name];
        trackPostCommit(hook.what, () => hook.run(job, msg.result));
      }
    }
    // Maintenance watermark: the counts must see the rows this batch just
    // committed, so it runs here. For every type: it goes by the writes.
    trackPostCommit('maintenance watermark', () => checkMaintenanceWatermarkAfterCommit(job, msg.writes));
  } catch (err) {
    if (err instanceof ClaimLostError) {
      log.warn('Result of a job that no longer holds its row; nothing applied', {
        jobId: msg.jobId,
        type: job?.type,
        attempts: claimedAttempts,
        writeCount: msg.writes.length,
      });
    } else {
      const errorMessage = getErrorMessage(err);
      log.error('Failed to apply child writes; marking job failed', {
        jobId: msg.jobId,
        type: job?.type,
        error: errorMessage,
      });
      await inQueueTurn('fail', () => handBackRow(claimKey(msg.jobId, claimedAttempts), () => repos.backgroundJobs.markFailed(msg.jobId, errorMessage, claimedAttempts)));
      await runTerminalFailureHooks(job, errorMessage);
      publishRealtime('jobs');
    }
  }
}

/** What each name in a definition's `hooks.afterCommit` runs, once the job's writes have landed. */
const AFTER_COMMIT_HOOKS: Record<
  AfterCommitHookName,
  { what: string; run: (job: BackgroundJob, result: unknown) => Promise<void> }
> = {
  'invalidate-frozen-archive': { what: 'frozen archives', run: job => invalidateFrozenArchivesForCompletedJob(job) },
  'record-maintenance-outcome': { what: 'maintenance ledger', run: recordMaintenanceAfterCommit },
};

/** What each name in a definition's `hooks.onTerminalFailure` runs. */
const TERMINAL_FAILURE_HOOKS: Record<TerminalFailureHookName, (job: BackgroundJob, reason: string) => Promise<void>> = {
  'pause-room-of-failed-turn': pauseRoomOfFailedTurn,
};

/**
 * Run the hooks a type names for a job that has failed for good. Asked after
 * every failed attempt: the one type that names a hook has a single attempt.
 */
async function runTerminalFailureHooks(job: BackgroundJob | undefined, failureReason: string): Promise<void> {
  if (!job) return;
  for (const name of definitionOf(job.type)?.hooks?.onTerminalFailure ?? []) {
    log.debug('Running a hook for a failed job', { jobId: job.id, type: job.type, hook: name });
    await TERMINAL_FAILURE_HOOKS[name](job, failureReason);
  }
}

/**
 * On terminal failure of an autonomous room's turn, nudge its room out of a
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
async function pauseRoomOfFailedTurn(job: BackgroundJob, failureReason: string): Promise<void> {
  try {
    const { reconcileFailedAutonomousTurn } = await import(
      '@/lib/services/chat-message/autonomous-room.service'
    );
    // In a turn as well: undone with another job's writes, the pause would
    // leave the room `running` with no turn in flight, which is the very thing
    // this puts right.
    await inQueueTurn('pause the room of a failed turn', () => reconcileFailedAutonomousTurn(
      job.payload as unknown as { chatId?: string; runId?: string } | undefined,
      failureReason,
    ));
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
// The chain lives in the dispatcher's global state (`applyChain`). A write that
// travels at once joins the same chain, by itself, and so does each chat an
// import replaces.

/**
 * Run `work` when every apply that was asked for before it has finished. The
 * place in the line is taken as this is called, before anything is awaited. A
 * failure is the caller's own and never reaches the next in line.
 *
 * An overwriting import runs its transaction in here too (`importChats`): the
 * turn on the connection alone would let it begin as soon as a job's main
 * partition had committed, with the job's follow-up writes still to come. The
 * chain is taken before a turn, never while one is held, and `work` must not
 * ask for the chain again: it would wait for itself.
 */
export async function inApplyChain<R>(work: () => Promise<R>): Promise<R> {
  const state = getState();
  const prev = state.applyChain;
  let release: () => void = () => {};
  state.applyChain = new Promise<void>(resolve => { release = resolve; });
  try { await prev; } catch { /* previous apply's error was already handled */ }
  try {
    return await work();
  } finally {
    release();
  }
}

/**
 * Apply a write the child sent as it was made (`travelsAtOnce`): a model call's
 * log row and usage, a recorded refusal, an embedding marked as failed. It is
 * in no batch and no transaction but its own, so it stands whatever becomes of
 * the job, and it holds the connection's turn, so another job's rollback cannot
 * undo it. It is applied for a job that is no longer tracked too, because what
 * it records did happen. Never throws: a write that fails is logged and undoes
 * nothing.
 */
export async function applyAlwaysWrite({ jobId, write }: ChildAlwaysWriteMessage): Promise<void> {
  const { method } = write;
  if (!travelsAtOnce(method)) {
    log.error('Refused a write sent outside its batch: only the ones listed as such may be', { jobId, method });
    return;
  }
  await inApplyChain(() => runOperation(`apply at once: ${method}`, async () => {
    try {
      const target = classifyWriteTarget(method);
      await outsideConnectionTurn(() =>
        withConnectionTurn(target, `apply at once: ${method}`, async () => applyRepositoryWrite(write)));
    } catch (err) {
      log.error('A record sent by a job could not be written', { jobId, method, error: getErrorMessage(err) });
      return;
    }
    log.debug('Applied a write outside its batch', { jobId, method });
    dispatchInvalidations([write]);
    // Inside the chain and after the turn, as the checks after a batch are.
    if (method === REFUSAL_LEDGER_INCREMENT) await runRefusalLedgerCheck(write, jobId);
  }));
}

/** Mark the job completed, in the transaction of its caller. False when it no longer holds its row. */
type CompleteJob = () => Promise<boolean>;

/** @throws ClaimLostError when `complete` says that the job no longer holds its row. */
async function applyWritesAtomically(
  jobId: string,
  writes: ChildWritePayload[],
  jobType: string | undefined,
  chatId: string | undefined,
  complete: CompleteJob,
): Promise<void> {
  if (writes.length === 0) {
    // Marked open inside the queue's turn: until then it only waits.
    const held = await inQueueTurn('complete', () => runOperation(applyLabel(jobType), complete));
    if (!held) throw new ClaimLostError(jobId);
    return;
  }

  // Wait for any in-progress apply to finish before we begin our own
  // transactions. Serializing the whole multi-partition apply is what makes
  // the cross-job folder reconcile race-free: the conflicting folder another
  // job created is fully committed and visible before this job's mount-index
  // transaction begins. Failures in the previous apply must not poison this
  // one, so swallow them — the dispatcher already marks each job's outcome.
  await inApplyChain(() =>
    // Marked from here and not before: an apply that waits for another does nothing.
    runOperation(applyLabel(jobType), () => applyUnderClaim(jobId, writes, jobType, chatId, complete)));
}

/**
 * {@link applyUnderClaim} for a job that has no row to complete. For tests of
 * the apply itself: the server applies nothing without a claim.
 */
export async function applyWritesUnsafe(
  jobId: string,
  writes: ChildWritePayload[],
  jobType?: string,
  chatId?: string,
): Promise<void> {
  await applyUnderClaim(jobId, writes, jobType, chatId, async () => true);
}

/**
 * Complete a job and apply its buffered writes, partitioned by target database.
 *
 * The main database's transaction is the outermost, and its first statement is
 * `complete`: a job that no longer holds its row has nothing applied, in any
 * database. The mount-index and llm-logs partitions each commit in a
 * transaction of their own, on their own connection, inside it. When the main
 * one fails after a sibling has committed, the sibling's writes stand and a
 * retry makes them again. The order and the failure policy depend on whether
 * the job's main-DB writes are primary (see {@link isMainPrimaryJobType} and the
 * AUTONOMOUS_ROOM_TURN rationale in `write-partition.ts`):
 *
 *   - **main-primary** (autonomous turn): the main writes are made first, and a
 *     failure of one aborts before any secondary write runs. The secondary
 *     partitions are best-effort — a failure is rolled back, logged, and
 *     swallowed so the non-idempotent chat turn survives a dropped doc-store
 *     effect rather than being retried into a duplicate message.
 *   - **all-or-nothing** (every other, idempotent, handler): the secondary
 *     partitions are applied first so a secondary failure prevents the main
 *     commit (e.g. don't mark a chunk embedded if its mount-index embedding
 *     write failed), then the main writes. Any failure throws → the job is
 *     marked FAILED and the existing retry path re-runs the handler.
 *
 * The open documents (`chat_documents`, in the main database) of a file the
 * batch moves are re-pointed once the others have committed
 * ({@link followOpenDocuments}), and those of a file it deletes are closed
 * ({@link closeDeletedDocuments}). The job's own writes to them stay in the main
 * partition, but for the few that mean something else before a move than after
 * it ({@link openDocumentWritesThatWait}).
 *
 * `chatId` is the chat the job worked for: where an edit that could not be
 * saved is reported ({@link reportRefusedDocumentWrites}).
 *
 * Once the main transaction has committed the job is done, so what follows it
 * never throws.
 *
 * @throws ClaimLostError when the job no longer holds its row.
 */
async function applyUnderClaim(
  jobId: string,
  writes: ChildWritePayload[],
  jobType: string | undefined,
  chatId: string | undefined,
  complete: CompleteJob,
): Promise<void> {
  const parts = partitionWrites(writes);
  const movesFiles = writes.some(w => w.method === LINK_MOVE);
  const opens: WaitingOpens = movesFiles
    ? await openDocumentWritesThatWait(writes, jobId)
    : { waiting: new Set(), astray: new Map() };
  if (opens.waiting.size > 0) parts.main = parts.main.filter(w => !opens.waiting.has(w));
  // Memory-id-keyed writes (`memories.update`) name no character; resolve
  // their owners now, while the row still exists to be read (bug 217).
  const memoryOwners = lookupMemoryOwners(memoryIdsNeedingOwnerLookup(writes), jobId);
  // Likewise the subject buckets of any digest the batch deletes, whose
  // Commonplace files are owed in the transaction that deletes it. When they
  // cannot be read the job fails, with nothing written.
  const { digestBucketsDeletedByWrites } = await import('@/lib/memory/commonplace-mirror');
  const deletedDigestBuckets = await digestBucketsDeletedByWrites(writes);

  // Real I/O before any transaction opens.
  const mainPrimary = isMainPrimaryJobType(jobType);
  const prepare = mainPrimary ? prepareBestEffort : preparePartition;
  const applyMountIndex = await prepare('mountIndex', getRawMountIndexDatabase(), parts.mountIndex, jobId);
  const applyLlmLogs = await prepare('llmLogs', getRawLLMLogsDatabase(), parts.llmLogs, jobId);
  const secondaries = (['mountIndex', 'llmLogs'] as const).filter(target => parts[target].length > 0);

  // An open that waits for its move is made after the partitions, while the mode
  // the job set for the chat is written with the main one. No hint goes out
  // between the two (#1165); for any other batch the hints go as they come due.
  let made = writes;
  const applyAll = async (owe: OweCommonplaceFiles): Promise<ReplayedDocuments> => {
    const replayed = await inMainTransaction(jobId, writes, secondaries, async () => {
      if (!(await complete())) throw new ClaimLostError(jobId);
      for (const [holderId, subjects] of deletedDigestBuckets) owe(holderId, subjects);
      // Before any write, in either database: a change is made whole or not at all.
      const leftOut = await changesLeftOut(writes, shutStoresOfBatch(), jobId);
      if (leftOut.changes.size > 0) made = writes.filter(w => !leftOut.has(w));
      if (mainPrimary) await replayMainWrites(parts.main, leftOut);
      const documents = await applyMountIndex(leftOut);
      await applyLlmLogs(leftOut);
      if (!mainPrimary) await replayMainWrites(parts.main, leftOut);
      // Last, on the chats as the batch leaves them, and saved with it.
      await leftOut.undone.settle(chatId, jobId);
      return documents;
    });
    // Before the realtime hints go out, so that what they have read again is right.
    if (movesFiles) {
      await followOpenDocuments(made, replayed.made, opens, jobId).catch(err => {
        log.error('Could not settle the open documents after a committed batch', { jobId, error: getErrorMessage(err) });
      });
    }
    return replayed;
  };
  const documents = await whileDigestsChange(async (owe) =>
    opens.waiting.size > 0 ? holdRealtimeWhile(() => applyAll(owe)) : applyAll(owe));

  try {
    await followUpCommit(jobId, made, chatId, { documents, memoryOwners, deletedDigestBuckets, storeWrites: parts.mountIndex });
  } catch (err) {
    log.error('Work after a committed batch failed; the job stays completed', { jobId, error: getErrorMessage(err) });
  }
}

/** What is left to do for a batch once it has committed. In the apply chain, and under no turn. */
async function followUpCommit(
  jobId: string,
  writes: ChildWritePayload[],
  chatId: string | undefined,
  { documents, memoryOwners, deletedDigestBuckets, storeWrites }: {
    documents: ReplayedDocuments;
    memoryOwners: ReadonlyMap<string, string>;
    deletedDigestBuckets: Map<string, Set<string>>;
    storeWrites: ChildWritePayload[];
  },
): Promise<void> {
  // Before the closing: a document that has followed its record is open on no deleted file.
  await followRenamedRecords(documents.renamed, documents.written, jobId);
  await closeDeletedDocuments(documents.removed, chatId, jobId);

  // After every partition commits, fire cache invalidations across the whole
  // batch. They are idempotent and safe even when a best-effort secondary
  // partition was dropped.
  dispatchInvalidations(writes, memoryOwners);
  await dropArchivesOfDeletedMemories(writes, jobId);
  trackPostCommit('digest mirror', () => mirrorDeletedDigestsAfterCommit(deletedDigestBuckets, jobId));

  // Whether a dangerous verdict moves its chat is decided here, on the chat as
  // it stands. Still inside the apply chain, so the flip's own writes cannot
  // land in another job's open transaction. (A recorded refusal is not in the
  // batch: `applyAlwaysWrite` makes its check.)
  await runClassifierSwitchChecks(writes, jobId);

  // Search chunks for the database documents the batch wrote: the child
  // cannot build them from a write it has only buffered. Awaited inside the
  // apply chain for the same reason as the checks above.
  await rechunkDocumentsAfterCommit(writes, documents.written, jobId);

  // Edits the parent could not put onto a document that had changed: the tool
  // told the model they were saved, so the chat is told they were not.
  await reportRefusedDocumentWrites(documents.refused, chatId, jobId);
  if (documents.dropped) await reportDroppedDocumentWrites(storeWrites, chatId, jobId);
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
    const { afterChange } = await import('@/lib/mount-index/after-change');
    const links = written.size > 0
      ? await getRepositories().docMountFileLinks.findByIdsWithContent([...written.keys()])
      : [];
    if (links.length < written.size) {
      log.debug('Documents the batch wrote and then deleted are not indexed', {
        jobId, deleted: written.size - links.length,
      });
    }
    const landed = new Set(written.values());
    // One left out because its store takes no write now was not changed, and its chunks are not to be.
    const shut = await shutStoresAmong(documents.map(doc => doc.mountPointId));
    const toIndex = [
      ...links.map(({ mountPointId, relativePath }) => ({ mountPointId, relativePath })),
      ...documents.filter(doc => !landed.has(documentAddress(doc)) && !shut.has(doc.mountPointId)),
    ];
    for (const doc of toIndex) {
      // Never throws: it logs and leaves the link at chunkCount 0.
      await reindexAfterDatabaseWrite(doc.mountPointId, doc.relativePath);
    }
    for (const mountPointId of new Set([...documents, ...toIndex].map(d => d.mountPointId))) {
      if (shut.has(mountPointId)) continue;
      // Each on its own: a failure for one store is not one for the next.
      await afterChange('queue the vectors of the documents a job wrote', { jobId, mountPointId },
        () => enqueueEmbeddingJobsForMountPoint(mountPointId), 0);
      await afterChange('count the files of a store a job wrote to', { jobId, mountPointId },
        async () => { await getRepositories().docMountPoints.refreshStats(mountPointId); }, undefined);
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
   * `kept`: a new document was for a path the job had moved a file away from,
   * and that move was not made, so the file is still there (#1114).
   * `lost`: a move found its document deleted; `relativePath` is where that was
   * (#1120).
   * `shut`: the store takes no write, having been switched off or a conversion
   * having begun since the tool answered (#1507). Whatever it was, it was not done.
   */
  reason: 'changed' | 'gone' | 'taken' | 'unmoved' | 'kept' | 'lost' | 'shut';
  stillAt?: string;
  /** For `unmoved` and `lost`: the link or folder row that did not move. */
  rowId?: string;
  /** For `lost`: where the document was to go, in the same store. */
  movedTo?: string;
  /** For `lost`: the same destination, whichever store it is in. */
  lostTo?: FileAddress;
  /** For `lost`: another file, one characters may know of, is at the destination. */
  newPathFilled?: boolean;
  /** For `lost`: an edit of the document was refused too, and is told with it. */
  editLost?: boolean;
  /** For `gone`: an edit of the text that was there, not a whole new text. */
  isEdit?: boolean;
  /** For `unmoved`: it is a folder that did not move. */
  isFolder?: boolean;
  /** The store itself says a file concerned is hidden from characters. */
  hidden?: boolean;
  /**
   * The texts that say whether the document is hidden from characters, any one
   * of them being enough: what it holds now (null when that could not be read
   * as text), the write's own when nothing is there, both for a taken path.
   */
  policyTexts: Array<string | null>;
  /** The tool call whose write it was; absent for a write of Quilltap's own. */
  toolCall?: ToolCallMark;
}

/** Whether a refusal is about a document that characters may not know of. */
const refusalIsClosed = ({ hidden, policyTexts, relativePath }: RefusedDocumentWrite): boolean =>
  hidden === true || policyTexts.some(text => !policyFor(relativePath, 'markdown', text ?? '').characterRead);

/** Where a file is in the document stores. */
interface FileAddress {
  mountPointId: string;
  relativePath: string;
}

/** A buffered move of a link that was made: where the file was, and where it is. */
interface MadeMove {
  from: FileAddress;
  to: FileAddress;
}

/** The writes to the open documents that are made after a batch's moves. */
interface WaitingOpens {
  waiting: Set<ChildWritePayload>;
  /**
   * The opens of a file the job moves, by the path it saw the file at, where
   * somebody else had moved the file first: `from` is that path, and `to` is
   * where the file is, kept up to date by {@link followOpenDocuments}.
   */
  astray: Map<ChildWritePayload, MadeMove[]>;
}

/** What became of the documents a partition wrote. */
interface ReplayedDocuments {
  refused: RefusedDocumentWrite[];
  /** The link each saved write went to, with the {@link documentAddress} written to. */
  written: Map<string, string>;
  /** Each buffered {@link LINK_MOVE} that was made in a database-backed store. */
  made: Map<ChildWritePayload, MadeMove>;
  /** The files of database-backed stores that the batch deleted. */
  removed: RemovedFile[];
  /** The renames each projection in the batch told of, in the order they ran ({@link followRenamedRecords}). */
  renamed: RenamedRecords[];
  /** The whole partition failed and was rolled back: none of it was saved. */
  dropped?: boolean;
}

/** A file a batch deleted, where it was at that moment. */
interface RemovedFile extends FileAddress {
  hiddenFromCharacters: boolean;
  /** Who is said to have deleted it; without one, nobody is told. */
  deletedBy?: RemovedFileOrigin['deletedBy'];
}

/** The records one projection gave other file names: the paths they left and took. */
interface RenamedRecords {
  mountPointId: string;
  moves: Array<{ from: string; to: string }>;
}

/**
 * The renames a buffered document write tells of: a projection's first write
 * carries them all (`LinkDocumentInput.renames`). Null for any other write.
 */
function renamesToldBy(w: ChildWritePayload): RenamedRecords | null {
  const input = w.args[0] as { mountPointId?: unknown; renames?: unknown } | undefined;
  if (typeof input?.mountPointId !== 'string' || !Array.isArray(input.renames)) return null;
  const moves = (input.renames as Array<{ from?: unknown; to?: unknown } | null>)
    .filter((move): move is { from: string; to: string } =>
      typeof move?.from === 'string' && typeof move?.to === 'string' && !!move.from && !!move.to)
    .map(({ from, to }) => ({ from, to }));
  return moves.length > 0 ? { mountPointId: input.mountPointId, moves } : null;
}

/** The buffered write that deletes a file from a store. */
const LINK_DELETE = 'docMountFileLinks.deleteWithGC';

/** The buffered write that moves a file to another path or store. */
const LINK_MOVE = 'docMountFileLinks.moveLink';

/**
 * The buffered write that replaces a link's chunks. Only a picture described
 * during the job buffers one: the parent indexes a document the job wrote,
 * after the commit in a database-backed store and at once on disk (#1121).
 */
const CHUNKS_REPLACE = 'docMountChunks.replaceForLink';

/** The buffered write that renames or moves a store folder's row. */
const FOLDER_UPDATE = 'docMountFolders.update';

/** Whether a buffered write changes which documents are open in a chat, and where they are. */
function changesOpenDocuments(w: ChildWritePayload): boolean {
  return w.method.startsWith('chatDocuments.');
}

/** The buffered write that opens a document in a chat. */
const DOCUMENT_OPEN = 'chatDocuments.openDocument';

/** The path a buffered {@link DOCUMENT_OPEN} opens, letter case aside. */
function openedPath(w: ChildWritePayload): string {
  return String((w.args[1] as { filePath?: unknown } | undefined)?.filePath ?? '').toLowerCase();
}

/**
 * What a buffered write puts in a document's place whole, a new document or a
 * replacement; null for an edit of the text that was there, and for any other
 * write. The job child tells the two apart the same way (`wholeSeq`).
 */
function wholeDocumentWrite(w: ChildWritePayload): BufferedDocumentInput | null {
  if (w.method !== DOCUMENT_CONTENT_WRITE) return null;
  const input = w.args[0] as BufferedDocumentInput | undefined;
  return input && typeof input.mergeBase !== 'string' ? input : null;
}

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
  quiet?: boolean;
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

/**
 * Whether a write files a document for a custom tool. The Librarian had announced
 * nothing of it (`lib/pascal/file-effects.ts`), so she tells nothing when it is not
 * made: her note names the document and its store to the room, and the author may keep
 * both from the table. `UndoneWork` tells those who read the roll that it did not happen.
 * Of all that a custom tool writes, a filing alone is made with `neverReplace`; an
 * object that its roll hands over is not one.
 */
const filedByCustomTool = (w: ChildWritePayload): boolean =>
  w.toolCall?.tool === 'run_custom' && (w.args[0] as BufferedDocumentInput | undefined)?.neverReplace === true;

/**
 * Whether a document write is of Quilltap's own (`LinkDocumentInput.quiet`): the mark on
 * a letter, or the letter. The Librarian had announced nothing of it, and a note of hers
 * would show the room whose postbox it is in, so she tells nothing when it is refused.
 */
const isQuiet = (w: ChildWritePayload): boolean => (w.args[0] as BufferedDocumentInput | undefined)?.quiet === true;

/** What the replay of a batch knows of the addresses its documents go to. */
interface BatchAddresses {
  /** The link that held each before any of the batch's writes ({@link addressesHeldBefore}). */
  before: ReadonlyMap<string, string>;
  /**
   * `before`, each document the batch has written since, and each path it has
   * moved a file away from ({@link holdMovedFrom}).
   */
  held: Set<string>;
  /**
   * Where the batch meant to make a new document and something else was there,
   * with the reason its refusal was told by.
   */
  refusedCreates: Map<string, 'taken' | 'kept'>;
  /**
   * The real link of each document the batch has written, by
   * {@link jobDocumentKey}: what the child's stand-in id for it means here
   * ({@link resolveBufferedLink}). An entry outlives a move, because the child
   * goes on seeing the file at the path it wrote, and ends with the link.
   * Never filled from a lookup by path, which could find somebody else's file.
   */
  links: Map<string, string>;
  /**
   * Where a move of the batch was left out and the file is therefore still
   * there, with its link's id. The job wrote what follows as though the file
   * had gone, so a new document for the address must not replace it (#1114).
   */
  unmoved: Map<string, string>;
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
    if (w.method === LINK_MOVE) return true;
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
 *
 * A document somebody else deleted or moved before the batch is applied is not
 * found here. If the job moved it too, that move says so ({@link holdMovedFrom}).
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

/**
 * Count the path a buffered move leaves among the addresses the job emptied
 * itself, whatever becomes of the move: a new document the job wrote there
 * later was meant for an empty path, and is saved although somebody else
 * deleted or moved the original before the batch was applied (#1136). Where the
 * original is still at the path, `unmoved` refuses the new document first.
 *
 * Only a later write is affected. One before the move replaces the document
 * itself, and so does one after a rename that changes letter case alone. Such a
 * rename after a move away puts the document back at its old path. If it is
 * `gone`, a write there must not bring it back, so the path no longer counts.
 * If it is not, the path stays: the job may yet delete the document there.
 */
function holdMovedFrom(w: ChildWritePayload, gone: boolean, addresses: BatchAddresses, jobId: string): void {
  const [linkId, dest, origin] = w.args as [string, FileAddress, MovedFileOrigin | undefined];
  if (!origin) return;
  if (documentAddress(origin) === documentAddress(dest)) {
    if (gone && addresses.held.delete(documentAddress(origin))) {
      log.debug('A buffered move puts a document that is gone back at its old path; a rewrite there is of that document', {
        jobId, linkId, mountPointId: origin.mountPointId, relativePath: origin.relativePath,
      });
    }
    return;
  }
  if (addresses.held.has(documentAddress(origin))) return;
  addresses.held.add(documentAddress(origin));
  log.debug('Noted the path a buffered move leaves; a new document the job wrote there later may be saved', {
    jobId, linkId, mountPointId: origin.mountPointId, relativePath: origin.relativePath,
  });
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
 * earlier in the batch (`held`): that is a new file, and it is written, also
 * when somebody else had deleted or moved the original first (#1136).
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
 * A whole-file write to a path the job had moved a file away from is refused
 * too when that move was left out ({@link refuseTakenMove}): the file is still
 * there, and the write was meant for an empty path (#1114). An edit there was
 * made from the file's own text and lands on it as usual.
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
  const refuseTaken = async (reason: 'taken' | 'kept'): Promise<RefusedDocumentWrite> => ({
    mountPointId: input.mountPointId,
    relativePath: input.relativePath,
    reason,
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
  const createRefused = input?.mergeBase === undefined ? undefined : addresses.refusedCreates.get(documentAddress(input));
  if (createRefused) {
    log.warn('A buffered document edit was not saved: the new document it changed was refused', { ...where, reason: createRefused });
    return refuseTaken(createRefused);
  }
  if (input?.mountPointId && input.relativePath && typeof input.mergeBase !== 'string'
    && addresses.unmoved.has(documentAddress(input))) {
    log.warn('A buffered new document was not saved: the file moved away from its path is still there', where);
    addresses.refusedCreates.set(documentAddress(input), 'kept');
    // From here on the child means the new document by its stand-in id.
    addresses.links.delete(jobDocumentKey(input));
    return refuseTaken('kept');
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
    addresses.refusedCreates.set(documentAddress(input), 'taken');
    return refuseTaken('taken');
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
      isEdit: typeof input.mergeBase === 'string',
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
 * What there is to tell of a write that was left out because its store takes none
 * now: the tool, and for a document the Librarian, had said that it was done. Null
 * for one that she told nobody of: Quilltap's own record ({@link isQuiet}), what a custom tool files
 * ({@link filedByCustomTool}), or one of the moves that a folder's move makes for the
 * files in it.
 */
async function refuseShut(w: ChildWritePayload, readCurrentText: ReadCurrentText | null): Promise<RefusedDocumentWrite | null> {
  if (w.method === DOCUMENT_CONTENT_WRITE) {
    const input = w.args[0] as BufferedDocumentInput;
    if (isQuiet(w) || (input.mergeBase === undefined && (!createToTellOf(input) || filedByCustomTool(w)))) return null;
    return {
      mountPointId: input.mountPointId, relativePath: input.relativePath, reason: 'shut',
      policyTexts: [input.content, readCurrentText ? await readCurrentText(input.mountPointId, input.relativePath) : null],
    };
  }
  if (w.method === FOLDER_UPDATE) {
    const [folderId, patch] = w.args as [string, { path?: unknown } | undefined];
    const row = typeof patch?.path === 'string' ? await getRepositories().docMountFolders.findById(folderId) : null;
    if (!row) return null;
    return {
      mountPointId: row.mountPointId, relativePath: row.path, reason: 'shut', isFolder: true,
      hidden: isUnderDisguisesFolder(row.path) || isUnderDisguisesFolder(patch!.path as string), policyTexts: [],
    };
  }
  const announced = w.method === LINK_MOVE ? w.args[2] : w.method === LINK_DELETE ? (w.args[1] as RemovedFileOrigin | undefined)?.deletedBy : null;
  const link = announced ? await getRepositories().docMountFileLinks.findByIdWithContent(w.args[0] as string) : null;
  if (!link) return null;
  return {
    mountPointId: link.mountPointId, relativePath: link.relativePath, reason: 'shut',
    hidden: link.allowCharacterRead === false, policyTexts: [],
  };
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
 * Whether a buffered move must be left out, something else having taken its
 * destination: somebody else's file, or one the job itself moved there earlier
 * in the batch. Replayed, it would fail on the store's path index and take
 * every document the job wrote down with it (#1108 for a document the batch
 * made, #1114 for one that was there before). The document stays where it is,
 * and the refusal is told. Null when the move can be made: the destination is
 * free or held by the document itself (a case-only rename). A document that is
 * gone never gets here; {@link refuseLostMove} has answered for it.
 *
 * In a folder-backed store the index follows the disk at once
 * (`changeFolderStoreIndex`), so no move there is buffered any more. As a
 * backstop, one that is met is left out unless it changes letter case alone:
 * the disk says where the file is, and replayed it could take the link to a
 * path the file has left (#1116). There is nothing to tell then, so the
 * refusal is null.
 */
async function refuseTakenMove(
  w: ChildWritePayload,
  readCurrentText: ReadCurrentText | null,
  jobId: string,
): Promise<{ from: string; refusal: RefusedDocumentWrite | null } | null> {
  const [linkId, dest] = w.args as [string, { mountPointId: string; relativePath: string }];
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const link = await docMountFileLinks.findByIdWithContent(linkId);
  if (!link) return null;
  const from = documentAddress(link);
  const where = {
    jobId, linkId, from: link.relativePath, mountPointId: dest.mountPointId, relativePath: dest.relativePath,
  };
  if ((await docMountPoints.findById(dest.mountPointId))?.mountType !== 'database') {
    if (from === documentAddress(dest)) return null;
    log.debug('A buffered change of a path\'s letter case was passed over: the file has moved since', where);
    return { from, refusal: null };
  }
  const occupant = await docMountFileLinks.findByMountPointAndPath(dest.mountPointId, dest.relativePath);
  if (!occupant || occupant.id === linkId) return null;
  log.warn('A buffered move was not made: its destination was taken meanwhile', where);
  return {
    from,
    refusal: {
      mountPointId: dest.mountPointId,
      relativePath: dest.relativePath,
      reason: 'unmoved',
      stillAt: link.relativePath,
      rowId: linkId,
      hidden: link.allowCharacterRead === false || occupant.allowCharacterRead === false,
      policyTexts: [
        readCurrentText ? await readCurrentText(link.mountPointId, link.relativePath) : null,
        readCurrentText ? await readCurrentText(dest.mountPointId, dest.relativePath) : null,
      ],
    },
  };
}

/**
 * What a buffered move whose link is gone leaves to tell (#1120): the tool and
 * the Librarian announced the move, and the document is not at the new path. The
 * child sent the old path and the document's policy with the move
 * (`MovedFileOrigin`), because the row that held them went with the link.
 *
 * Null when there is nothing to tell. The job deleted the document itself. The
 * destination is not in a database-backed store, where the file moved on disk
 * when the tool ran. Or the move carries no origin: it is one of those a folder
 * move makes for the files inside it, which are never told of one by one, and
 * nothing would say whether the file was hidden from characters.
 */
async function refuseLostMove(
  w: ChildWritePayload,
  deletedByJob: ReadonlySet<string>,
  jobId: string,
): Promise<RefusedDocumentWrite | null> {
  const [linkId, dest, origin] = w.args as [string, FileAddress, MovedFileOrigin | undefined];
  const where = { jobId, linkId, from: origin?.relativePath, mountPointId: dest.mountPointId, relativePath: dest.relativePath };
  if (deletedByJob.has(linkId)) {
    log.debug('A buffered move was passed over: the job itself had deleted the document', where);
    return null;
  }
  if (!origin) {
    log.debug('A buffered move that came with its folder was passed over: the file was deleted meanwhile', where);
    return null;
  }
  if ((await getRepositories().docMountPoints.findById(dest.mountPointId))?.mountType !== 'database') {
    log.debug('A buffered move outside the database-backed stores was passed over: the file is no longer indexed', where);
    return null;
  }
  log.warn('A buffered move was not made: the document was deleted meanwhile', where);
  return {
    mountPointId: origin.mountPointId,
    relativePath: origin.relativePath,
    reason: 'lost',
    rowId: linkId,
    lostTo: { mountPointId: dest.mountPointId, relativePath: dest.relativePath },
    ...(origin.mountPointId === dest.mountPointId ? { movedTo: dest.relativePath } : {}),
    hidden: origin.characterRead !== true
      || isUnderDisguisesFolder(origin.relativePath) || isUnderDisguisesFolder(dest.relativePath),
    policyTexts: [],
  };
}

/**
 * Add a {@link refuseLostMove} refusal, keeping it to one note per document. A
 * later move takes the place of an earlier one, its destination being the last
 * address the chat was given. An edit refused because the document was gone is
 * told in the same note: on its own it says the document may have been moved,
 * which would send the character to the new path.
 */
function addLostMove(refused: RefusedDocumentWrite[], lost: RefusedDocumentWrite): RefusedDocumentWrite[] {
  const sameDocument = (r: RefusedDocumentWrite): boolean => r.rowId === lost.rowId && r.reason === 'lost'
    || r.reason === 'gone' && documentAddress(r) === documentAddress(lost);
  const earlier = refused.filter(sameDocument);
  return [...refused.filter(r => !sameDocument(r)), {
    ...lost,
    editLost: earlier.some(r => r.reason === 'gone' || r.editLost === true),
    policyTexts: earlier.flatMap(r => r.policyTexts),
  }];
}

/**
 * Tell an edit made after a lost move with that move, the job still seeing the
 * document at its old path. A whole new text there is another document's, so its
 * refusal is told on its own, and an edit that follows it is of that document
 * and not of the one that was to be moved. Whether the edit was taken in.
 */
function foldIntoLostMove(refused: RefusedDocumentWrite[], refusal: RefusedDocumentWrite): boolean {
  if (refusal.reason !== 'gone' || !refusal.isEdit) return false;
  const here = refused.filter(r => documentAddress(r) === documentAddress(refusal));
  const lost = here.find(r => r.reason === 'lost');
  // One refused before the move was folded into it, so any still here came after.
  if (!lost || here.some(r => r.reason === 'gone' && !r.isEdit)) return false;
  lost.editLost = true;
  lost.policyTexts.push(...refusal.policyTexts);
  return true;
}

/**
 * Say of each lost move, once the batch's writes are made, whether another file
 * is at its destination: one the job wrote or moved there, or somebody else's.
 * The note must not send the character away from it (#1120). A file hidden from
 * characters is not mentioned.
 */
async function lookAtLostDestinations(refused: RefusedDocumentWrite[], jobId: string): Promise<void> {
  for (const lost of refused) {
    if (lost.reason !== 'lost' || !lost.lostTo) continue;
    const { mountPointId, relativePath } = lost.lostTo;
    const occupant = await getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
    lost.newPathFilled = !!occupant && occupant.allowCharacterRead !== false;
    log.debug('Looked for another file at the destination of a move that was not made', {
      jobId, mountPointId, relativePath, found: !!occupant, told: lost.newPathFilled,
    });
  }
}

/**
 * The move a buffered {@link LINK_MOVE} with a real link id is about to make,
 * for {@link followOpenDocuments}. Null when the link is gone, or in a
 * folder-backed store: there the file moved on disk when the tool ran, and the
 * job re-pointed the open documents itself.
 */
async function databaseMoveOf(w: ChildWritePayload): Promise<MadeMove | null> {
  const [linkId, { mountPointId, relativePath }] = w.args as [string, FileAddress];
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const link = await docMountFileLinks.findByIdWithContent(linkId);
  if (!link || (await docMountPoints.findById(link.mountPointId))?.mountType !== 'database') return null;
  return { from: { mountPointId: link.mountPointId, relativePath: link.relativePath }, to: { mountPointId, relativePath } };
}

/**
 * The file a buffered {@link LINK_DELETE} with a real link id is about to delete,
 * for {@link closeDeletedDocuments}. Null in a folder-backed store, where the file
 * went from disk when the tool ran and the job closed the open documents itself.
 */
async function databaseDeleteOf(w: ChildWritePayload): Promise<RemovedFile | null> {
  const [linkId, origin] = w.args as [string, RemovedFileOrigin | undefined];
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const link = await docMountFileLinks.findByIdWithContent(linkId);
  if (!link || (await docMountPoints.findById(link.mountPointId))?.mountType !== 'database') return null;
  return {
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    hiddenFromCharacters: link.allowCharacterRead === false || isUnderDisguisesFolder(link.relativePath),
    ...(origin?.deletedBy ? { deletedBy: origin.deletedBy } : {}),
  };
}

/** A folder move that was left out ({@link refuseTakenFolderMove}). */
interface UnmovedFolder {
  mountPointId: string;
  from: string;
  to: string;
}

/**
 * The folder counterpart of {@link refuseTakenMove}: a buffered folder rename
 * whose new path another folder holds by now, somebody else's or one the job
 * made. It would fail on the folders' path index the same way. The writes that
 * follow it for what is inside must be left out with it ({@link insideUnmovedFolder}).
 */
async function refuseTakenFolderMove(
  w: ChildWritePayload,
  jobId: string,
): Promise<{ folder: UnmovedFolder; refusal: RefusedDocumentWrite | null } | null> {
  const [folderId, patch] = w.args as [string, { path?: unknown } | undefined];
  if (typeof patch?.path !== 'string') return null;
  const { docMountFolders, docMountPoints } = getRepositories();
  const row = await docMountFolders.findById(folderId);
  if (!row) return null;
  const occupant = await docMountFolders.findByMountPointAndPath(row.mountPointId, patch.path);
  if (!occupant || occupant.id === folderId) return null;
  const folder: UnmovedFolder = { mountPointId: row.mountPointId, from: row.path, to: patch.path };
  const inDatabase = (await docMountPoints.findById(row.mountPointId))?.mountType === 'database';
  log.warn('A buffered folder move was not made: its destination was taken meanwhile', { jobId, folderId, inDatabase, ...folder });
  return {
    folder,
    refusal: inDatabase
      ? {
          mountPointId: folder.mountPointId,
          relativePath: folder.to,
          reason: 'unmoved',
          stillAt: folder.from,
          rowId: folderId,
          isFolder: true,
          hidden: isUnderDisguisesFolder(folder.from) || isUnderDisguisesFolder(folder.to),
          policyTexts: [],
        }
      : null,
  };
}

/**
 * Whether a buffered write carries something inside a folder whose own move was
 * left out to where that folder was going. `linkId` is the real id of the link
 * a {@link LINK_MOVE} names, null when the batch never saved it.
 */
async function insideUnmovedFolder(w: ChildWritePayload, linkId: string | null, folder: UnmovedFolder): Promise<boolean> {
  const { docMountFolders, docMountFileLinks } = getRepositories();
  if (w.method === FOLDER_UPDATE) {
    const [folderId, patch] = w.args as [string, { path?: unknown } | undefined];
    if (typeof patch?.path !== 'string' || !isInsideStoreFolder(patch.path, folder.to)) return false;
    const row = await docMountFolders.findById(folderId);
    return !!row && row.mountPointId === folder.mountPointId && isInsideStoreFolder(row.path, folder.from);
  }
  if (w.method !== LINK_MOVE || !linkId) return false;
  const dest = w.args[1] as { mountPointId: string; relativePath: string };
  if (dest.mountPointId !== folder.mountPointId || !isInsideStoreFolder(dest.relativePath, folder.to)) return false;
  const link = await docMountFileLinks.findByIdWithContent(linkId);
  return !!link && link.mountPointId === folder.mountPointId && isInsideStoreFolder(link.relativePath, folder.from);
}

/**
 * The writes to the open documents that must be made after the batch's moves,
 * in {@link followOpenDocuments}, and not with the main partition. A crash or an
 * error between the two would lose them, the chat already saying the document
 * is open, so only those wait that would go to the wrong entry: from the first
 * open of a path a move has given to another file, being the move's
 * destination, or its source with a new document written there since. What
 * follows that open waits with it, to keep the job's order.
 *
 * So does an open of a file the job moves that somebody else had moved first
 * ({@link WaitingOpens.astray}): no move of the batch starts from the path the
 * job opened, so no entry there would follow the file.
 *
 * Any other write comes to the same before the moves as after them. An open of
 * a moved file by its old path, which the job still sees it at, even comes out
 * right only before: the entry then follows the file.
 */
async function openDocumentWritesThatWait(writes: ChildWritePayload[], jobId: string): Promise<WaitingOpens> {
  if (!writes.some(w => w.method === DOCUMENT_OPEN)) return { waiting: new Set(), astray: new Map() };
  /** The addresses the job saw its moved files at. */
  const left = new Set<string>();
  /** The paths where another file is after a move than before it. */
  const passedOn = new Set<string>();
  /** The files the job moves that are not where it saw them, by the address it saw. */
  const strays = new Map<string, MadeMove>();
  /** Of those addresses, the ones the job has moved the file away from by now. */
  const strayLeft = new Set<string>();
  const astray: WaitingOpens['astray'] = new Map();
  let from = writes.length;
  try {
    // First, because the job may open a file before it moves it.
    const moved = new Map<string, FileAddress | null>();
    for (const w of writes) {
      if (w.method !== LINK_MOVE) continue;
      const [linkId, , origin] = w.args as [string, FileAddress, MovedFileOrigin | undefined];
      if (moved.has(linkId) || bufferedLinkDocumentKey(linkId) !== null) continue;
      const link = await getRepositories().docMountFileLinks.findByIdWithContent(linkId);
      moved.set(linkId, link);
      if (!link || !origin || documentAddress(link) === documentAddress(origin)) continue;
      strays.set(documentAddress(origin), {
        from: { mountPointId: origin.mountPointId, relativePath: origin.relativePath },
        to: { mountPointId: link.mountPointId, relativePath: link.relativePath },
      });
    }
    for (const [at, w] of writes.entries()) {
      if (w.method === LINK_MOVE) {
        const [linkId, dest, origin] = w.args as [string, FileAddress, MovedFileOrigin | undefined];
        if (origin && documentAddress(origin) === documentAddress(dest)) strayLeft.delete(documentAddress(origin));
        else if (origin) strayLeft.add(documentAddress(origin));
        const link = moved.get(linkId);
        const source = bufferedLinkDocumentKey(linkId) ?? (link ? jobDocumentKey(link) : null);
        // Only the letter case changes, so it is the same file at the path.
        if (source === jobDocumentKey(dest)) continue;
        passedOn.add(dest.relativePath.toLowerCase());
        if (source) left.add(source);
      } else if (w.method === DOCUMENT_OPEN) {
        const opens = [...strays.values()].filter(stray => stray.from.relativePath.toLowerCase() === openedPath(w));
        if (opens.length > 0) astray.set(w, opens);
        if (opens.length > 0 || passedOn.has(openedPath(w))) from = Math.min(from, at);
      } else {
        const whole = wholeDocumentWrite(w);
        if (!whole) continue;
        if (left.has(jobDocumentKey(whole))) passedOn.add(whole.relativePath.toLowerCase());
        // A new document in the moved one's place: an open there is of that.
        if (strayLeft.has(documentAddress(whole))) strays.delete(documentAddress(whole));
      }
    }
  } catch (err) {
    // The chat must be saved whatever is wrong with the mount index.
    from = writes.findIndex(w => w.method === LINK_MOVE);
    log.warn('Could not look up the files a batch moves; its open documents wait for the moves', {
      jobId, error: getErrorMessage(err),
    });
  }
  const waiting = new Set(writes.slice(from).filter(changesOpenDocuments));
  log.debug('Sorted out which writes to the open documents wait for the moves of a batch', {
    jobId, waiting: waiting.size, astray: astray.size,
  });
  return { waiting, astray };
}

/**
 * Make one of the job's opens of a file that somebody else had moved away
 * before the batch was applied ({@link WaitingOpens.astray}), and take the
 * entry to where the file is now. The job opened the entry the chat had for the
 * file, if there was one, so that is first put back at the old path for the
 * open to find: it keeps its id, by which the job may close it later.
 *
 * Only those entries go: any other at the path is not of this file. If the chat
 * had an entry there already and there is a file at the path, it is that
 * file's, and stays. Returns how many entries were moved.
 */
async function openWhereItWent(
  w: ChildWritePayload,
  strays: readonly MadeMove[],
  follow: (move: MadeMove, only: ReadonlySet<string>) => Promise<number>,
  jobId: string,
): Promise<number> {
  const { chatDocuments, docMountFileLinks } = getRepositories();
  const entriesAt = async (filePath: string): Promise<Set<string>> => new Set(
    (await chatDocuments.findByFilePath(filePath)).filter(row => row.chatId === w.args[0]).map(row => row.id),
  );
  const already = await entriesAt(openedPath(w));
  const ofFile = new Set<string>();
  if (already.size === 0) {
    for (const { from, to } of strays) {
      const entries = await entriesAt(to.relativePath);
      if (entries.size === 0) continue;
      await follow({ from: to, to: from }, entries);
      entries.forEach(id => ofFile.add(id));
    }
  }
  let opened: string | undefined;
  let followed = 0;
  try {
    opened = (await applyRepositoryWrite(w) as { id?: string } | null | undefined)?.id;
  } finally {
    if (opened) ofFile.add(opened);
    for (const stray of strays) {
      const { mountPointId, relativePath } = stray.from;
      if (opened && already.has(opened) && await docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath)) {
        log.debug('An open document stays with the other file that is at its path now', { jobId, mountPointId, relativePath });
        continue;
      }
      if (ofFile.size > 0) followed += await follow(stray, ofFile);
    }
  }
  return followed;
}

/** The repositories as a sweep of the open documents sees them when it may touch only some entries. */
function repositoriesWithOpenDocuments(only: ReadonlySet<string>): RepositoryContainer {
  const repos = getRepositories();
  const findByFilePath: typeof repos.chatDocuments.findByFilePath = async filePath =>
    (await repos.chatDocuments.findByFilePath(filePath)).filter(row => only.has(row.id));
  return Object.create(repos, {
    chatDocuments: { value: Object.create(repos.chatDocuments, { findByFilePath: { value: findByFilePath } }) },
  });
}

/**
 * Point the open documents of every file a batch moved in a database-backed
 * store at the new path, and make the writes that waited for it
 * ({@link openDocumentWritesThatWait}), in the order the job did the two. Run
 * once the partitions have committed, because only then is it known which moves
 * were made: an entry re-pointed for one that was left out, or rolled back,
 * would show whatever file took the destination (#1115). The job child therefore
 * sends no re-pointing of its own for such a store
 * (`sweepChatDocumentsAfterMove`).
 *
 * Best-effort, write by write: the batch is already committed.
 */
async function followOpenDocuments(
  writes: ChildWritePayload[],
  made: ReplayedDocuments['made'],
  { waiting, astray }: WaitingOpens,
  jobId: string,
): Promise<void> {
  const { sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
  const follow = ({ from, to }: MadeMove, only?: ReadonlySet<string>): Promise<number> => sweepChatDocumentsAfterMove({
    scope: 'document_store',
    mountPoint: from.mountPointId,
    mountPointId: from.mountPointId,
    oldFilePath: from.relativePath,
    newFilePath: to.relativePath,
    newMountPointId: to.mountPointId,
  }, { logFields: { jobId }, ...(only ? { repos: repositoriesWithOpenDocuments(only) } : {}) });
  /** Every file an open of the job went astray from, with where it is as the moves are gone through. */
  const strays = new Set([...astray.values()].flat());
  /** Where the file that was at an address is now, while the job has put no other there. */
  const vacated = new Map<string, MadeMove>();
  /** Every path a chat has a document at, so that a big folder's move is not a query for each file. */
  let openPaths: Set<string> | null = null;
  let followed = 0;
  for (const w of writes) {
    const whole = wholeDocumentWrite(w);
    if (whole) vacated.delete(documentAddress(whole));
    const move = made.get(w);
    if (!move && !waiting.has(w)) continue;
    try {
      if (!move) {
        openPaths = null;
        const wentAway = astray.get(w);
        if (wentAway) {
          followed += await openWhereItWent(w, wentAway, follow, jobId);
          continue;
        }
        await applyRepositoryWrite(w);
        if (w.method !== DOCUMENT_OPEN) continue;
        // Opened by the path the file had before the move: nothing is there now.
        for (const gone of vacated.values()) {
          if (gone.from.relativePath.toLowerCase() === openedPath(w)) followed += await follow(gone);
        }
        continue;
      }
      const { from, to } = move;
      for (const stray of strays) {
        if (documentAddress(stray.to) === documentAddress(from)) stray.to = to;
      }
      for (const [address, earlier] of vacated) {
        if (documentAddress(earlier.to) === documentAddress(from)) vacated.set(address, { from: earlier.from, to });
      }
      vacated.set(documentAddress(from), move);
      vacated.delete(documentAddress(to));
      openPaths ??= new Set((await getRepositories().chatDocuments.findAll()).map(row => row.filePath.toLowerCase()));
      if (!openPaths.has(from.relativePath.toLowerCase())) continue;
      const rows = await follow(move);
      if (rows > 0) openPaths = null;
      followed += rows;
    } catch (err) {
      openPaths = null;
      log.error('Could not update the open documents after a committed batch', {
        jobId, method: w.method, error: getErrorMessage(err),
      });
    }
  }
  log.debug('Open documents settled after a batch that moves files', {
    jobId, moves: made.size, waited: waiting.size, followed,
  });
}

/**
 * Point the open documents of every record a batch renamed at its new file. A
 * projection renames a record's file by writing the new one and deleting the old
 * (`projectArrayIntoVaultFolder`), which the parent would take for a file that
 * was deleted and close its documents; in the Salon they follow (#1152, #1159).
 * Where another record took the old path nothing is deleted at all, and the
 * documents would stay on the other record's file (#1163). The job child cannot
 * save the rows itself (`rowMover`), so each projection tells of its renames
 * with its first write ({@link renamesToldBy}). A rename counts only when the
 * batch saved the write at its new path: where that was refused, the record is
 * not there, and a delete closes the documents as before. Best-effort.
 *
 * One group for each projection, in the order the batch ran them. A record
 * renamed twice in a turn is two groups, and the second starts where the first
 * ended: `followMovedFiles` takes the moves it is handed as made at once, so the
 * two together would be followed last-first, onto a path the second projection
 * deleted.
 */
async function followRenamedRecords(
  renamed: readonly RenamedRecords[],
  written: ReplayedDocuments['written'],
  jobId: string,
): Promise<void> {
  if (renamed.length === 0) return;
  try {
    const saved = new Set(written.values());
    const { followMovedFiles } = await import('@/lib/mount-index/vault-projection');
    let followed = 0;
    let left = 0;
    for (const { mountPointId, moves } of renamed) {
      const made = moves.filter(({ to }) => saved.has(documentAddress({ mountPointId, relativePath: to })));
      left += moves.length - made.length;
      followed += made.length;
      await followMovedFiles(mountPointId, made);
    }
    log.debug('Open documents followed the records a batch renamed', { jobId, projections: renamed.length, followed, left });
  } catch (err) {
    log.error('Could not have the open documents follow the records a committed batch renamed', { jobId, error: getErrorMessage(err) });
  }
}

/**
 * Close the documents that were open on the files a batch deleted in
 * database-backed stores, and tell the other chats that had one open, as the tool
 * does itself where a delete is not buffered (#1151). The job child closes nothing
 * for such a delete, since it may yet be left out (`sweepChatDocumentsAfterDelete`).
 * Run once the partitions have committed and the moves have been followed; a path
 * that has a file again by then keeps its open documents. Best-effort.
 */
async function closeDeletedDocuments(removed: readonly RemovedFile[], chatId: string | undefined, jobId: string): Promise<void> {
  if (removed.length === 0) return;
  try {
    // Most files a job deletes are open nowhere.
    const openPaths = new Set((await getRepositories().chatDocuments.findPlaces()).map(row => row.filePath.toLowerCase()));
    const open = removed.filter(({ relativePath }) => openPaths.has(relativePath.toLowerCase()));
    if (open.length === 0) return;
    const { closeDocumentsOfDeletedFile } = await import('@/lib/services/librarian-notifications/deleted-open-documents');
    for (const { mountPointId, relativePath, hiddenFromCharacters, deletedBy } of open) {
      await closeDocumentsOfDeletedFile(
        {
          scope: 'document_store', mountPoint: mountPointId, mountPointId, deletedPath: relativePath,
          before: { ownPath: relativePath, throughLinks: [] },
        },
        {
          ...(chatId ? { actingChatId: chatId } : {}),
          origin: deletedBy ?? { kind: 'by-user' },
          hiddenFromCharacters: hiddenFromCharacters || !deletedBy,
        },
      );
    }
    log.debug('Closed the documents open on files a batch deleted', { jobId, deleted: removed.length, wereOpen: open.length });
  } catch (err) {
    log.error('Could not close the documents open on files a committed batch deleted', { jobId, error: getErrorMessage(err) });
  }
}

/** The buffered writes that change what a store holds, as a character's tools do. */
function changesDocuments(w: ChildWritePayload): boolean {
  return [DOCUMENT_CONTENT_WRITE, LINK_BLOB_CONTENT, LINK_DELETE, LINK_MOVE, FOLDER_UPDATE, FOLDER_DELETE, DOC_MOUNT_FOLDER_CREATE]
    .includes(w.method);
}

/**
 * Tell the job's chat that none of the batch's document changes were saved, the
 * mount-index partition having failed after the chat was committed
 * ({@link prepareBestEffort}): each change was announced there as made.
 * Best-effort, and names no document.
 */
async function reportDroppedDocumentWrites(
  writes: ChildWritePayload[],
  chatId: string | undefined,
  jobId: string,
): Promise<void> {
  const changes = writes.filter(changesDocuments).length;
  if (changes === 0) return;
  if (!chatId) {
    log.warn('Document changes were dropped in a job with no chat to tell', { jobId, changes });
    return;
  }
  try {
    const { postLibrarianChangesLostAnnouncement } = await import('@/lib/services/librarian-notifications/writer');
    await postLibrarianChangesLostAnnouncement({ chatId });
    log.debug('Told the chat that the document changes of a batch were dropped', { jobId, chatId, changes });
  } catch (err) {
    log.error('Could not report the dropped document changes of a batch', { jobId, chatId, error: getErrorMessage(err) });
  }
}

/**
 * Tell the job's chat, once per document, that an edit announced there was
 * not saved. A refused move is filed under its destination but is about the
 * document it left behind, so it is told apart from text refused at that same
 * path: "still at its old path" must not stand in for "not saved". So is a new
 * document refused where another was kept (#1117): an edit of the older one may
 * have been refused at that path before. So is a move whose document was deleted
 * (#1120): something else may have been refused at its old path. A job with no chat has nobody to tell,
 * and a document hidden from characters is never named in one: `UndoneWork` tells
 * the operator of it, and its writer. The refusal is in the log either way. Best-effort: the batch is already committed.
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
    const { postLibrarianEditRefusedAnnouncement } = await import('@/lib/services/librarian-notifications/writer');
    const told = new Set<string>();
    for (const refusal of refused) {
      const { mountPointId, relativePath, reason, stillAt, isFolder, movedTo, newPathFilled, editLost, toolCall } = refusal;
      const address = documentAddress({ mountPointId, relativePath });
      const key = reason === 'unmoved' || reason === 'kept' || reason === 'lost' || reason === 'shut' ? `${address}\u0000${reason}\u0000${stillAt ?? ''}` : address;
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
        ...(isFolder ? { isFolder } : {}),
        ...(movedTo ? { movedTo } : {}),
        ...(newPathFilled ? { newPathFilled } : {}),
        ...(editLost ? { editLost } : {}),
        // A document tool's change was announced to those who can read the store; the correction follows it.
        ...(toolCall && !toolCall.tool.startsWith('doc_') ? { toldRoom: true } : {}),
        hiddenFromCharacters: refusalIsClosed(refusal),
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

/** The write that records a moderation refusal on a chat. It travels at once. */
const REFUSAL_LEDGER_INCREMENT = 'chats.incrementModerationRefusalCount';

/**
 * Ask whether the refusal just recorded moves its chat to Unmoderated: the
 * child can send the increment but can neither read the count nor act on it.
 * The increment's optional third argument says who refused. Best-effort: the
 * increment stands, so a failure here is logged. The ledger module is imported
 * dynamically to keep the Concierge's service graph out of the dispatcher's
 * static imports.
 */
async function runRefusalLedgerCheck(write: ChildWritePayload, jobId: string): Promise<void> {
  const [chatId, , refusedBy] = write.args as [unknown, unknown, unknown];
  if (typeof chatId !== 'string' || !chatId) return;
  const lastRefusal = refusedBy && typeof refusedBy === 'object' && typeof (refusedBy as { provider?: unknown }).provider === 'string'
    ? refusedBy as { provider: string; modelName?: string | null }
    : null;
  log.debug('A job recorded a moderation refusal; running the auto-switch check', { jobId, chatId });
  try {
    const { maybeAutoSwitchAfterRefusal } = await import(
      '@/lib/services/dangerous-content/refusal-ledger'
    );
    await maybeAutoSwitchAfterRefusal(chatId, lastRefusal);
  } catch (err) {
    log.error('Refusal-ledger auto-switch check failed after a recorded refusal', {
      jobId,
      chatId,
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
 * stands now. Best-effort like {@link runRefusalLedgerCheck}: the batch is already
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
 * Run `work` in one transaction on `target`, for the batch `writes` belong to.
 * Throws on any failure, after rolling that database back.
 *
 * The repository methods are async, so the transaction is held open around
 * them by `withAsyncTransaction`. It holds the connection's turn from BEGIN to
 * COMMIT, so nothing else that takes one ({@link inQueueTurn}) can write
 * between two of the awaits.
 */
function inApplyTransaction<R>(
  target: WriteDbTarget,
  jobId: string,
  writes: ChildWritePayload[],
  work: () => Promise<R>,
): Promise<R> {
  const who = `apply job ${jobId}`;
  return withConnectionTurn(target, who, async () => {
    // A replayed write drops its store's cached chunks before this transaction
    // commits. Hold the word to the child until it has (or has rolled back).
    const tellChild = holdMountInvalidations();
    try {
      return await withAsyncTransaction(target, who, work, { jobId, methods: [...new Set(writes.map(w => w.method))] });
    } finally {
      tellChild();
    }
  });
}

/**
 * Run `work` in the batch's outermost transaction, on the main connection.
 * Throws on any failure, after rolling the main database back. The child hears
 * of a changed store once this one is settled, the partitions inside included.
 *
 * The turns of the `secondaries` the batch writes to are taken before BEGIN:
 * waiting for one inside would let any other write join the open transaction.
 */
async function inMainTransaction<R>(
  jobId: string,
  writes: ChildWritePayload[],
  secondaries: readonly SecondaryTarget[],
  work: () => Promise<R>,
): Promise<R> {
  // The first of the list ends up outermost, which is the order turns nest in.
  const inTurns = (['main', ...secondaries] as const).reduceRight<() => Promise<R>>(
    (inner, target) => () => withConnectionTurn(target, `apply job ${jobId}`, inner),
    () => inApplyTransaction('main', jobId, writes, work),
  );
  return inTurns();
}

/** The batch's writes to the main database, in order. Its caller has the transaction open. */
async function replayMainWrites(writes: ChildWritePayload[], leftOut: LeftOutChanges): Promise<void> {
  for (const w of writes) {
    if (leftOut.has(w)) continue;
    try {
      await applyRepositoryWrite(w);
    } catch (error) {
      // A character's, project's or group's own record, whose store, or one that
      // a file of it is hard-linked into, was switched off after the job asked.
      // The update asks about every file before it writes the first
      // (`guardDocumentWrites`), and writes the row last, so the record is as it
      // was, or the message says which of its files were saved. The rest of the
      // job stands.
      if (!isStoreShut(error)) throw error;
      log.warn('A buffered change was not made: its store takes no write now', { method: w.method, error: error.message });
      await leftOut.undone.leftOut(w);
    }
  }
}

/** The databases whose partition commits inside the main transaction. */
type SecondaryTarget = Exclude<WriteDbTarget, 'main'>;

/** Makes one partition's writes, but for the changes that are left out. */
type ApplyPartition = (leftOut: LeftOutChanges) => Promise<ReplayedDocuments>;

const nothingReplayed = (): ReplayedDocuments => ({ refused: [], written: new Map(), made: new Map(), removed: [], renamed: [] });

/**
 * Do the real I/O of one secondary partition's writes, and answer the function
 * that applies them in a transaction on the partition's own connection. That
 * one throws on any failure, after rolling the partition back, and answers,
 * once committed, what became of the documents it wrote
 * ({@link applyDocumentWrite}). An empty partition does nothing.
 */
async function preparePartition(
  partition: SecondaryTarget,
  db: Database | null,
  writes: ChildWritePayload[],
  jobId: string,
): Promise<ApplyPartition> {
  if (writes.length === 0) return async () => nothingReplayed();
  if (!db) {
    throw new DatabaseUnavailableError(
      `Cannot apply ${partition} writes for job ${jobId}: database connection is not initialized`,
    );
  }
  const ready = await preNormalizeWrites(writes, jobId);
  const readCurrentText = await loadCurrentTextReader(ready);
  const folderHasContents = await loadFolderCheck(ready);
  return (leftOut) => inApplyTransaction(partition, jobId, ready, () =>
    replayWrites(partition, ready, readCurrentText, folderHasContents, leftOut, jobId));
}

/** The body of {@link preparePartition}'s transaction: the writes, in their order. */
async function replayWrites(
  partition: SecondaryTarget,
  writes: ChildWritePayload[],
  readCurrentText: ReadCurrentText | null,
  folderHasContents: FolderHasContents | null,
  leftOut: LeftOutChanges,
  jobId: string,
): Promise<ReplayedDocuments> {
  const isMount = partition === 'mountIndex';
  // bufferedFolderId → existing folderId, populated when a concurrent folder
  // create is reconciled to an already-committed row (mount-index only).
  const folderRemap = new Map<string, string>();
  let refused: RefusedDocumentWrite[] = [];
  const written: ReplayedDocuments['written'] = new Map();
  const made: ReplayedDocuments['made'] = new Map();
  const removed: RemovedFile[] = [];
  const renamed: RenamedRecords[] = [];

  const before = isMount ? await addressesHeldBefore(writes) : new Map<string, string>();
  const addresses: BatchAddresses = {
    before, held: new Set(before.keys()), refusedCreates: new Map(), links: new Map(), unmoved: new Map(), written,
  };
  /** The folder whose move was left out just now, while the writes for what is inside it follow. */
  let unmovedFolder: UnmovedFolder | null = null;
  /** The links the job itself has deleted, and the folders made for moves that were lost. */
  const deletedByJob = new Set<string>();
  const madeForNothing: string[] = [];
  /** The link has moved elsewhere after all, or was deleted: its move that was not made needs no note. */
  const noLongerUnmoved = (linkId: unknown): void => {
    for (const [address, id] of addresses.unmoved) {
      if (id === linkId) addresses.unmoved.delete(address);
    }
    refused = refused.filter(r => (r.reason !== 'unmoved' && r.reason !== 'lost') || r.rowId !== linkId);
  };
  /** Whether a write may not be made, its store taking none; what was announced of it is then taken back. */
  const leftOutOfShutStore = async (w: ChildWritePayload): Promise<boolean> => {
    const shut = isMount ? await leftOut.shutStoreOf(w) : null;
    if (!shut) return false;
    log.warn('A buffered change was not made: its store takes no write now', { jobId, method: w.method, ...shut });
    const refusal = await refuseShut(w, readCurrentText);
    if (refusal) refused.push({ ...refusal, toolCall: w.toolCall });
    await answerFor(w, refusal !== null);
    await noteStillThere(w);
    return true;
  };
  /** A write that is not made: what its tool said of it is taken back, here or by the Librarian's note. */
  const answerFor = async (w: ChildWritePayload, librarianTells: boolean): Promise<void> => {
    await leftOut.undone.leftOut(w);
    if (librarianTells) leftOut.undone.toldElsewhere(w);
  };
  /**
   * The file of a move or a delete that was left out is still at the path it was to
   * leave ({@link refuseTakenMove}): what the job wrote there later must not replace
   * it. One that the job made itself has its real id by now, or was never saved and
   * is not there.
   */
  const noteStillThere = async (left: ChildWritePayload): Promise<void> => {
    if (left.method !== LINK_MOVE && left.method !== LINK_DELETE) return;
    const w = resolveBufferedLink(left, addresses, jobId);
    if (!w) return;
    const link = await getRepositories().docMountFileLinks.findByIdWithContent(w.args[0] as string);
    if (link) addresses.unmoved.set(documentAddress(link), link.id);
    if (w.method === LINK_MOVE) madeForNothing.push(...((w.args[2] as MovedFileOrigin | undefined)?.madeFolderIds ?? []));
  };
  /**
   * Whether this is the old file of a record that a projection gave another name,
   * and the file of that name was refused: the old one is then all there is of it.
   */
  const renameWasRefused = (file: FileAddress): boolean => renamed.some(({ mountPointId, moves }) =>
    mountPointId === file.mountPointId && moves.some(({ from, to }) =>
      sameStorePath(from, file.relativePath) && addresses.refusedCreates.has(documentAddress({ mountPointId, relativePath: to }))));
  for (const raw of writes) {
    // Redirect any folder reference an earlier same-batch create reconciled
    // to an existing folder row (no-op when nothing has been remapped).
    let w = isMount ? rewriteFolderRefs(raw, folderRemap) : raw;
    if (w.method !== FOLDER_UPDATE && w.method !== LINK_MOVE) unmovedFolder = null;

    // Another part of the change cannot be made ({@link changesLeftOut}). Where
    // this one's own store takes writes, nobody is told that it does not.
    if (leftOut.has(raw)) {
      if (!(await leftOutOfShutStore(w))) {
        log.debug('A buffered write was left out with the rest of its change', { jobId, method: w.method, oneChange: w.oneChange });
        await answerFor(w, false);
        await noteStillThere(w);
      }
      continue;
    }

    // A link's delete or move is asked about below, once its id is the real one.
    if (w.method !== LINK_DELETE && w.method !== LINK_MOVE && await leftOutOfShutStore(w)) continue;

    if (isMount && w.method === DOC_MOUNT_FOLDER_CREATE) {
      await applyFolderCreateIdempotent(w, folderRemap, jobId);
      continue;
    }
    if (folderHasContents && w.method === FOLDER_DELETE && await folderFilledMeanwhile(w, folderHasContents, jobId)) {
      continue;
    }

    if (w.method === DOCUMENT_CONTENT_WRITE) {
      // Whether or not this write is saved: each rename is checked against its own.
      const told = renamesToldBy(w);
      if (told) renamed.push(told);
      let shutThroughLink = false;
      const refusal = await applyDocumentWrite(w, readCurrentText, addresses, jobId).catch((error: unknown) => {
        // The document is a hard link, and its other name is in a store that takes no write now.
        if (!isStoreShut(error)) throw error;
        log.warn('A buffered document write was not made: a hard link would carry it into a store that takes none', { jobId, error: error.message });
        shutThroughLink = true;
        return refuseShut(w, readCurrentText);
      });
      if (refusal && isQuiet(w)) {
        // A letter was said to be sent, and its sender is told that it was not. Nobody had read of a change to a file.
        const created = (w.args[0] as BufferedDocumentInput).createOnly === true;
        log.debug('A document write of Quilltap\'s own was refused', { jobId, reason: refusal.reason, created });
        if (created) await leftOut.undone.leftOut(w, 'name-taken');
        continue;
      }
      if (refusal && filedByCustomTool(w)) {
        // The store takes writes ({@link refuseShut} answers null for a filing), so another file has
        // the name: one that came meanwhile (`taken`), or one the job could not move away (`kept`).
        log.debug('A document that a custom tool files was refused; those who read the roll are told', { jobId, reason: refusal.reason });
        await leftOut.undone.leftOut(w, 'name-taken');
        continue;
      }
      if (refusal && !foldIntoLostMove(refused, refusal)) refused.push({ ...refusal, toolCall: w.toolCall });
      if (refusal || shutThroughLink) await answerFor(w, refusal !== null);
      else leftOut.undone.made(w);
      continue;
    }
    if (w.method === FOLDER_UPDATE) {
      if (unmovedFolder && await insideUnmovedFolder(w, null, unmovedFolder)) {
        log.debug('A folder stays with the folder around it, which was not moved', { jobId, folderId: w.args[0] });
        continue;
      }
      const taken = await refuseTakenFolderMove(w, jobId);
      unmovedFolder = taken?.folder ?? null;
      if (taken) {
        if (taken.refusal) refused.push({ ...taken.refusal, toolCall: w.toolCall });
        continue;
      }
    }
    let deleting: RemovedFile | null = null;
    if (w.method === LINK_DELETE || w.method === LINK_MOVE) {
      const resolved = resolveBufferedLink(w, addresses, jobId);
      if (!resolved) continue;
      w = resolved;
      if (w.method === LINK_MOVE) {
        const gone = !(await getRepositories().docMountFileLinks.findByIdWithContent(w.args[0] as string));
        holdMovedFrom(w, gone, addresses, jobId);
        // First, so that a file deleted out of a folder that was not moved
        // does not end the run of moves that stay with that folder.
        if (gone) {
          const lost = await refuseLostMove(w, deletedByJob, jobId);
          if (lost) refused = addLostMove(refused, { ...lost, toolCall: w.toolCall });
          madeForNothing.push(...((w.args[2] as MovedFileOrigin | undefined)?.madeFolderIds ?? []));
          continue;
        }
        if (await leftOutOfShutStore(w)) continue;
        if (unmovedFolder && await insideUnmovedFolder(w, w.args[0] as string, unmovedFolder)) {
          log.debug('A file stays with its folder, which was not moved', { jobId, linkId: w.args[0] });
          const [linkId, dest] = w.args as [string, FileAddress];
          const from = `${unmovedFolder.from}${dest.relativePath.slice(unmovedFolder.to.length)}`;
          addresses.unmoved.set(documentAddress({ mountPointId: dest.mountPointId, relativePath: from }), linkId);
          continue;
        }
        unmovedFolder = null;
        const taken = await refuseTakenMove(w, readCurrentText, jobId);
        if (taken) {
          if (taken.refusal) {
            refused.push({ ...taken.refusal, toolCall: w.toolCall });
            addresses.unmoved.set(taken.from, w.args[0] as string);
          }
          continue;
        }
        const move = await databaseMoveOf(w);
        if (move) made.set(raw, move);
        noLongerUnmoved(w.args[0]);
      } else {
        if (await leftOutOfShutStore(w)) continue;
        deleting = await databaseDeleteOf(w);
        if (deleting && renameWasRefused(deleting)) {
          log.warn('A buffered delete was not made: the file was to go because its record has another, and that one was refused', {
            jobId, linkId: w.args[0], mountPointId: deleting.mountPointId, relativePath: deleting.relativePath,
          });
          await noteStillThere(w);
          continue;
        }
      }
    }

    // The picture went after the job described it, deleted by somebody else
    // or, on disk, by the job itself. Its chunks would fail on the missing
    // link and take the whole partition with them (#1116).
    if (w.method === CHUNKS_REPLACE
      && !(await getRepositories().docMountFileLinks.findByIdWithContent(w.args[0] as string))) {
      log.debug('Chunks of a file that is no longer indexed were left out', { jobId, linkId: w.args[0] });
      continue;
    }

    const result = applyRepositoryWrite(w);
    const answer: unknown = result && typeof (result as { then?: unknown }).then === 'function' ? await result : result;
    if (w.method === LINK_DELETE) {
      if ((answer as DeletedLink | undefined)?.changed) {
        log.warn('A buffered delete was not made: the file, its caption or its place changed after the job read it; it stays', {
          jobId, linkId: w.args[0], mountPointId: deleting?.mountPointId, relativePath: deleting?.relativePath,
        });
        continue;
      }
      // The link is gone from here on, whichever paths it was written at.
      deletedByJob.add(w.args[0] as string);
      if (deleting) removed.push(deleting);
      for (const [key, linkId] of addresses.links) {
        if (linkId === w.args[0]) addresses.links.delete(key);
      }
      noLongerUnmoved(w.args[0]);
    }
  }
  await lookAtLostDestinations(refused, jobId);
  // The Librarian names none of these in the room ({@link reportRefusedDocumentWrites}).
  for (const refusal of refused) {
    const { mountPointId, relativePath, stillAt, reason, toolCall } = refusal;
    if (toolCall && refusalIsClosed(refusal)) {
      leftOut.undone.closedDocument({ mountPointId, relativePath: stillAt ?? relativePath, shut: reason === 'shut' }, toolCall);
    }
  }
  if (folderHasContents) await removeFoldersMadeForNothing(madeForNothing, folderRemap, folderHasContents, jobId);
  return { refused, written, made, removed, renamed };
}

/**
 * {@link preparePartition}, best-effort: a failure, of the preparation too, is
 * rolled back, logged, and swallowed, so that the main partition (the chat
 * turn) survives. Only for main-primary jobs.
 */
async function prepareBestEffort(
  partition: SecondaryTarget,
  db: Database | null,
  writes: ChildWritePayload[],
  jobId: string,
): Promise<ApplyPartition> {
  const drop = async (err: unknown, leftOut: LeftOutChanges): Promise<ReplayedDocuments> => {
    log.error('Secondary partition failed; effect dropped, chat preserved', {
      jobId,
      partition,
      writeCount: writes.length,
      error: getErrorMessage(err),
    });
    // The Librarian tells of it as a whole. An item among them was not made either, and no chat may name it.
    for (const { toolCall: _toldOfAlready, ...write } of writes) await leftOut.undone.leftOut(write);
    return { ...nothingReplayed(), dropped: true };
  };
  try {
    const apply = await preparePartition(partition, db, writes, jobId);
    return (leftOut) => apply(leftOut).catch((err) => drop(err, leftOut));
  } catch (err) {
    return (leftOut) => drop(err, leftOut);
  }
}

/** The buffered write that deletes a store folder's row. */
const FOLDER_DELETE = 'docMountFolders.delete';

type FolderHasContents = (mountPointId: string, folderId: string) => Promise<boolean>;

/**
 * The check {@link folderFilledMeanwhile} and {@link removeFoldersMadeForNothing}
 * make, loaded before the partition's transaction opens because loading a module
 * is real I/O. Null when the batch neither deletes a folder nor makes one for a
 * move.
 */
async function loadFolderCheck(writes: ChildWritePayload[]): Promise<FolderHasContents | null> {
  const mayDelete = (w: ChildWritePayload): boolean => w.method === FOLDER_DELETE
    || w.method === LINK_MOVE && ((w.args[2] as MovedFileOrigin | undefined)?.madeFolderIds.length ?? 0) > 0;
  if (!writes.some(mayDelete)) return null;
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
 * Take away, once the batch's writes are made, the folders it made only for a
 * move whose document had been deleted (#1120). One that turned out to be
 * somebody else's (`folderRemap`), or that holds anything by now, stays. One the
 * job asked for in its own right as well is not in the list (`ensureFolder`).
 */
async function removeFoldersMadeForNothing(
  folderIds: string[],
  folderRemap: ReadonlyMap<string, string>,
  folderHasContents: FolderHasContents,
  jobId: string,
): Promise<void> {
  const { docMountFolders } = getRepositories();
  // Innermost first: a folder is empty only once the one inside it has gone.
  for (const folderId of [...folderIds].reverse()) {
    if (folderRemap.has(folderId)) continue;
    const folder = await docMountFolders.findById(folderId);
    if (!folder || await folderHasContents(folder.mountPointId, folderId)) continue;
    await docMountFolders.delete(folderId);
    log.debug('Removed an empty folder made for a move that was not made', {
      jobId, mountPointId: folder.mountPointId, folderId, path: folder.path,
    });
  }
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
async function recordMaintenanceAfterCommit(job: BackgroundJob, result: unknown): Promise<void> {
  if (!result || typeof result !== 'object') return;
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
 * After a batch that deleted digests commits, rewrite those buckets'
 * `Commonplace/` files from what remains, so the vault stops presenting a
 * deleted digest as canon. Off the result path; a file that failed stays owed.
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

/**
 * A memory that a job in the child deleted (a chat's memories made again, the
 * episodes a closed scene replaced) leaves the frozen archives, here and in the
 * child. `retireMemories` does it for a deletion made in the parent.
 */
async function dropArchivesOfDeletedMemories(writes: readonly ChildWritePayload[], jobId: string): Promise<void> {
  const characterIds = charactersLosingMemories(writes);
  if (characterIds.size === 0) return;
  try {
    const { invalidateFrozenArchive } = await import('@/lib/memory/recall/archive');
    for (const characterId of characterIds) invalidateFrozenArchive(characterId);
    log.debug('Dropped the frozen memory archives of characters that lost memories', { jobId, characters: characterIds.size });
  } catch (err) {
    log.warn('Could not drop the frozen memory archives after a deletion', { jobId, error: getErrorMessage(err) });
  }
}

/**
 * Corpus-wide memory jobs change what a character's frozen memory archive
 * should hold, in this process and in the child. A sweep that ran in the child
 * is announced at this, its commit moment. Ordinary per-turn memory writes deliberately do NOT
 * invalidate — that would rebuild the archive every turn and defeat the
 * prefix cache it exists for — and neither does any type whose definition does
 * not name this hook.
 */
export async function invalidateFrozenArchivesForCompletedJob(job: BackgroundJob | undefined): Promise<void> {
  if (!job || !definitionOf(job.type)?.hooks?.afterCommit?.includes('invalidate-frozen-archive')) return;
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
  await failJobs(jobs, reason);
  return jobs.length;
}

/** Hand back jobs the server was running and could not wait for ({@link abandonInFlightJobs} is the child's). */
async function failServerJobs(jobs: readonly BackgroundJob[], reason: string): Promise<void> {
  log.warn('Handing back jobs that did not finish in the server', {
    reason,
    jobs: jobs.map(job => ({ jobId: job.id, type: job.type, attempts: job.attempts })),
  });
  await failJobs(jobs, reason);
}

/** Fail jobs nobody will report on, each on the attempt it was claimed with. */
async function failJobs(jobs: readonly BackgroundJob[], reason: string): Promise<void> {
  const repos = getRepositories();
  // One turn for all of them, asked for now: a result that comes after this
  // finds every one of the rows handed back, and applies nothing.
  await inQueueTurn('fail', async () => {
    for (const job of jobs) {
      try {
        await handBackRow(claimKey(job.id, job.attempts), () => repos.backgroundJobs.markFailed(job.id, reason, job.attempts));
      } catch (err) {
        log.error('Could not return an abandoned job to the queue', {
          jobId: job.id,
          error: getErrorMessage(err),
        });
      }
    }
  });
  for (const job of jobs) await runTerminalFailureHooks(job, reason);
  publishRealtime('jobs');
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
  await putBack(jobs);
  return jobs.length;
}

/** Put claimed jobs back as they were before their claim. */
async function putBack(jobs: readonly BackgroundJob[]): Promise<void> {
  const repos = getRepositories();
  // One turn for all of them, as in `failJobs`.
  await inQueueTurn('hand back', async () => {
    for (const job of jobs) {
      try {
        await handBackRow(claimKey(job.id, job.attempts), () => repos.backgroundJobs.returnToQueue(job.id, job.attempts));
      } catch (err) {
        log.error('Could not return a job to the queue', {
          jobId: job.id,
          error: getErrorMessage(err),
        });
      }
    }
  });
  publishRealtime('jobs');
}

/** One claim of a job. A job's id alone would let a late result of an older attempt speak for the newest. */
const claimKey = (jobId: string, attempts: number): string => `${jobId}:${attempts}`;

/**
 * Write one claim's hand-back: nothing will report on it any more. Call it in a
 * turn. When the write fails (a locked database) the row stays PROCESSING with
 * nobody at work, which keeps its room busy and its subject closed, and the
 * sweep that would find it stops with the claim loop. So the write is
 * remembered, for {@link handBackAgain}, and the failure is thrown.
 */
async function handBackRow(claim: string, write: () => Promise<unknown>): Promise<void> {
  const owed = getState().handBacksOwed!;
  try {
    await write();
    owed.delete(claim);
  } catch (err) {
    owed.set(claim, write);
    throw err;
  }
}

/**
 * Make the hand-backs that could not be written. Runs at each later start of
 * the dispatcher, before it claims, and through {@link handBackWhenAsked}. It
 * touches only claims this process has given up itself, each on its own
 * attempt, and never one made since. Never rejects.
 *
 * Calls made while a pass is under way share it. A pass ends at the first
 * failure that is the database's own (locked, closed), since the next write
 * would wait as long for the same answer: so it waits out at most one busy
 * timeout. A row that is refused for itself is passed over. What fails stays owed.
 */
export function handBackAgain(): Promise<void> {
  const state = getState();
  if (state.handBacksOwed!.size === 0) return Promise.resolve();
  state.handingBack ??= makeOwedHandBacks().finally(() => { state.handingBack = null; });
  return state.handingBack;
}

/**
 * {@link handBackAgain} for the processor that has given up on its child, which
 * asks at every new job. Nothing is done for a minute after a pass that left a
 * hand-back owed, so a database that stays locked holds the server for at most
 * one busy timeout a minute, however many jobs are queued.
 */
export function handBackWhenAsked(): Promise<void> {
  const { handingBack, handBackFailedAt } = getState();
  if (!handingBack && handBackFailedAt != null && performance.now() - handBackFailedAt < HAND_BACK_PAUSE_MS) {
    return Promise.resolve();
  }
  return handBackAgain();
}

async function makeOwedHandBacks(): Promise<void> {
  const state = getState();
  const owed = state.handBacksOwed!;
  let handedBack = 0;
  let refused = 0;
  let lastError: string | null = null;
  try {
    await inQueueTurn('hand back again', async () => {
      for (const [claim, write] of [...owed]) {
        try {
          await handBackRow(claim, write);
          handedBack++;
        } catch (err) {
          refused++;
          lastError = getErrorMessage(err);
          if (classifyDatabaseError(err) === 'environment') break;
        }
      }
    });
  } catch (err) {
    lastError = getErrorMessage(err);
  }
  state.handBackFailedAt = owed.size > 0 ? performance.now() : null;
  if (handedBack > 0) {
    log.info('Handed back jobs whose hand-back had failed', { handedBack });
    publishRealtime('jobs');
  }
  if (lastError !== null) {
    log.error('Could not hand back jobs again', { refused, stillOwed: owed.size, error: lastError });
  }
}

async function resetOrphanedJobs(): Promise<void> {
  const repos = getRepositories();
  const count = await inQueueTurn('reset orphans', () => repos.backgroundJobs.resetAllProcessingJobs());
  if (count > 0) {
    log.info('Reset orphaned PROCESSING jobs at startup', { count });
  }
}

/**
 * The 5-minute sweep for PROCESSING rows older than `timeoutMinutes`, except
 * the ones the dispatcher still tracks, the ones whose result it is handling and
 * the ones that run in the server. Exported for the processor shim.
 */
export async function resetStuckJobs(timeoutMinutes: number = 10): Promise<number> {
  const repos = getRepositories();
  // A job the dispatcher still tracks has a live handler in the child: slow,
  // not stuck. Sweeping it would re-dispatch it and run it twice (#412).
  // One whose result has arrived is finished, and only waits to be applied:
  // swept, it would lose its claim and its work with it.
  // Asked inside the turn, since a job may be claimed while this waits for it.
  let aliveIds: string[] = [];
  const count = await inQueueTurn('reset stuck jobs', () => {
    aliveIds = [...getInFlightJobIds(), ...getState().settling!.keys(), ...serverJobs().map(job => job.id)];
    return repos.backgroundJobs.resetStuckJobs(timeoutMinutes, aliveIds);
  });
  if (count > 0) {
    log.info('Reset stuck jobs', { count, timeoutMinutes, leftOut: aliveIds.length });
  }
  return count;
}
