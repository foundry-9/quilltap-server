/**
 * Background Job Queue Service
 *
 * Provides functions to enqueue background jobs for processing.
 * Jobs are stored in the database and processed by the job processor.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { BackgroundJobStatusEnum, BackgroundJobType, BackgroundJobTypeEnum, type BackgroundJob, type BackgroundJobStatus, type MessageEvent } from '@/lib/schemas/types';
import { RUNNING } from '@/lib/schemas/job-status-sets';
import { forEachRow } from '@/lib/utils/for-each-row';
import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import type {
  AutonomousRoomTurnPayload,
  CarinaMemoryExtractionPayload,
  CharacterAvatarGenerationPayload,
  CharacterHeadShouldersBackfillPayload,
  ChatDangerClassificationPayload,
  ContextSummaryPayload,
  ConversationRenderPayload,
  DisguiseRevealMemoriesPayload,
  EmbeddingGeneratePayload,
  EmbeddingReapplyProfilePayload,
  EmbeddingRefitPayload,
  EmbeddingReindexAllPayload,
  EstablishedFactMemoriesPayload,
  HistorySweepPayload,
  JobPayloads,
  JoinedTurn,
  LLMLogCleanupPayload,
  MemoryExtractionPayload,
  MemoryMaintenancePayload,
  MemoryRegenerateAllPayload,
  MemoryRegenerateChatPayload,
  SceneStateTrackingPayload,
  StoryBackgroundGenerationPayload,
  TitleUpdatePayload,
  WardrobeItemImageGenerationPayload,
  WardrobeOutfitAnnouncementPayload,
} from '@/lib/schemas/job-payloads';
import type { OperatorJobPayload, OperatorJobType } from '@/lib/schemas/job.types';
import type { QueueStats } from '@/lib/database/repositories';
import { currentTurnOpener } from '@/lib/database/repositories/background-jobs.repository';
import { JOB_DEFINITIONS, isMergedJob, type JobAbsorbs, type JobDefinition, type MergeRule } from './definitions';
import { EMBEDDING_GENERATE_ABSORBS } from './definitions/embedding';
import { exemptPhasesOf, memoryExtractionKey } from './definitions/memory';
import { ensureProcessorRunning } from './processor';
import { ACTIVITY_KINDS, emptyActivityCounts, type ActivityKind } from './activity-kinds';
import { getActivityCounts, getActivityStartTotals } from './activity-registry';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  JOB_LANES,
  LANE_PRIORITY,
  laneForJob,
  laneForPriority,
  memoryExtractionPassOf,
  priorityForLane,
  type JobLane,
  type MemoryExtractionPass,
} from './job-lanes';
import {
  COMPLETED_JOB_RETENTION_DAYS,
  DEAD_JOB_RETENTION_DAYS,
  retentionCutoff,
} from './maintenance/retention-constants';
import { getErrorMessage } from '@/lib/error-utils';
import { liveSwipeVariantIds } from '@/lib/chat/swipe-variants';
import { isAutonomousTurnAnchor, opensTurn } from '@/lib/services/chat-message/turn-transcript';
import { embeddingProfilesAwaitingKey } from './embedding-key-hold';
import { mapRows } from '@/lib/utils/for-each-row';

/**
 * Options for creating a job
 */
export interface EnqueueJobOptions {
  /** Run in this lane instead of the job's default. See job-lanes.ts for when. */
  lane?: JobLane;
  /** Maximum number of attempts (default: the type's, in its definition) */
  maxAttempts?: number;
  /** When the job should become eligible to run (default: now) */
  scheduledAt?: Date;
  /**
   * Write the job HELD instead of PENDING: the claimer never takes it until
   * it is released. Two kinds of job are held: an automatic avatar refresh,
   * until its chat's next turn (`enqueueCharacterAvatarGeneration`), and an
   * embedding job whose profile needs an API key it does not have, until a
   * key is saved (`enqueueEmbeddingGenerate`, `embedding-key-hold.ts`).
   */
  held?: boolean;
  /**
   * Skip the per-call dedup scan for enqueue helpers that own a precomputed
   * in-flight set. Set this when bulk-enqueuing many jobs in a tight loop —
   * e.g. the regenerate-chat handler enqueuing per-turn extractions, where
   * a per-call scan turns N enqueues into 2N DB queries.
   */
  skipDedupCheck?: boolean;
  /**
   * For a request a job makes from its own payload, which can be older than
   * the waiting job it is merged into: that one keeps its payload as it is,
   * but for what the type's definition lets it take from an older request
   * (`MergeRule.combineOlder`).
   */
  keepWaitingPayload?: boolean;
}

// What each job is asked with is defined with its schema.
export type {
  AutonomousRoomTurnPayload,
  CarinaMemoryExtractionPayload,
  CharacterAvatarGenerationPayload,
  CharacterHeadShouldersBackfillPayload,
  ChatDangerClassificationPayload,
  ContextSummaryPayload,
  ConversationRenderPayload,
  DisguiseRevealMemoriesPayload,
  EmbeddingGeneratePayload,
  EmbeddingReapplyProfilePayload,
  EmbeddingRefitPayload,
  EmbeddingReindexAllPayload,
  EpisodeRangePayload,
  EstablishedFactMemoriesPayload,
  HistorySweepPayload,
  LLMLogCleanupPayload,
  MemoryExtractionPayload,
  MemoryMaintenancePayload,
  MemoryRegenerateAllPayload,
  MemoryRegenerateChatPayload,
  SceneStateTrackingPayload,
  StoryBackgroundGenerationPayload,
  TitleUpdatePayload,
  TurnRereadPayload,
  WardrobeItemImageGenerationPayload,
  WardrobeOutfitAnnouncementPayload,
} from '@/lib/schemas/job-payloads';

// The grain lives with the lane table, which ranks an extraction by it.
export { memoryExtractionPassOf, type MemoryExtractionPass };

/**
 * Result of enqueueing a chat danger classification job
 */
export interface ChatDangerClassificationEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Result of enqueueing a conversation render job
 */
export interface ConversationRenderEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Result of enqueueing a scene state tracking job
 */
export interface SceneStateTrackingEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/** Enqueue a chat danger classification job. */
export async function enqueueChatDangerClassification(
  payload: ChatDangerClassificationPayload,
  options?: EnqueueJobOptions
): Promise<ChatDangerClassificationEnqueueResult> {
  return enqueue('CHAT_DANGER_CLASSIFICATION', payload, options);
}

/** Enqueue a scene state tracking job. */
export async function enqueueSceneStateTracking(
  payload: SceneStateTrackingPayload,
  options?: EnqueueJobOptions
): Promise<SceneStateTrackingEnqueueResult> {
  return enqueue('SCENE_STATE_TRACKING', payload, options);
}

/** Enqueue a history sweep. The tick and **Sweep now** ask {@link isHistorySweepInFlight} first. */
export async function enqueueHistorySweep(
  payload: HistorySweepPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  return enqueue('HISTORY_SWEEP', payload, options);
}

/**
 * Whether a scene close's memory job (`pass: 'scene-close'`) is queued or
 * running. Removing the close waits for it (#678): a running job admits its
 * memories as it goes and commits its episode retirement and cursor move at
 * the end, so a removal in between would leave memories naming a close that
 * no longer exists. A failed read throws.
 */
export async function isSceneCloseJobInFlight(chatId: string, sceneCloseId: string): Promise<boolean> {
  const active = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', ABSORBING_STATUSES.active, {
    payloadField: 'chatId',
    payloadValue: chatId,
  });
  const inFlight = active.some(job => {
    const payload = job.payload as unknown as MemoryExtractionPayload;
    return memoryExtractionPassOf(payload) === 'scene-close' && payload.sceneCloseId === sceneCloseId;
  });
  logger.debug('Checked for an in-flight scene-close job', {
    context: 'background-jobs.queue',
    chatId,
    sceneCloseId,
    activeExtractionJobs: active.length,
    inFlight,
  });
  return inFlight;
}

/** Whether any sweep of this history (or a continuation of one) is queued or running. A failed read throws. */
export async function isHistorySweepInFlight(historyId: string): Promise<boolean> {
  const active = await getRepositories().backgroundJobs.findAbsorbers('HISTORY_SWEEP', ABSORBING_STATUSES.active);
  return active.some(job => (job.payload as unknown as HistorySweepPayload).historyId === historyId);
}

/** Enqueue a conversation render job (Scriptorium). */
export async function enqueueConversationRender(
  payload: ConversationRenderPayload,
  options?: EnqueueJobOptions
): Promise<ConversationRenderEnqueueResult> {
  return enqueue('CONVERSATION_RENDER', payload, options);
}

/**
 * The statuses whose jobs may take a request in, by the rule. `'held'` is for a
 * request that is itself written HELD: it collapses into a held job, never into
 * one already queued to run, and no other request joins a held one.
 */
const ABSORBING_STATUSES: Record<JobAbsorbs | 'held', BackgroundJobStatus[]> = {
  pending: ['PENDING'],
  active: ['PENDING', 'PROCESSING'],
  held: ['HELD'],
};

export interface DedupedEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Put `payload` in the place of a waiting job's. False when the job was
 * claimed, released or cancelled since it was read, or the write failed: the
 * request then needs a job of its own, unless {@link stillStandsForRequest}. In
 * the job child the write is buffered and answers `undefined`, which counts as
 * done.
 */
async function replaceWaitingPayload(
  waiting: BackgroundJob,
  payload: Record<string, unknown>,
): Promise<boolean> {
  if (waiting.status !== 'PENDING' && waiting.status !== 'HELD') return false;
  const context = { context: 'background-jobs.queue', type: waiting.type, existingJobId: waiting.id };
  try {
    const replaced = await getRepositories().backgroundJobs.updateQueuedPayload(waiting.id, waiting.status, payload);
    if (replaced === false) {
      logger.debug(`[${waiting.type}] The waiting job is no longer waiting; its payload was kept`, context);
      return false;
    }
    logger.debug(`[${waiting.type}] Replaced the waiting job's payload with the newer request`, context);
    publishRealtime('jobs');
    return true;
  } catch (error) {
    logger.warn(`[${waiting.type}] Failed to replace a waiting job's payload; it keeps its own`, {
      ...context,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Under an `'active'` rule: whether a waiting job that could not be given the
 * newer payload covers the request all the same, because it was claimed since
 * it was read (or the write failed and it still waits). A second job would do
 * its work again. False when it is gone or could not be read.
 */
async function stillStandsForRequest(absorber: BackgroundJob): Promise<boolean> {
  const status = (await getRepositories().backgroundJobs.findById(absorber.id))?.status;
  logger.debug(`[${absorber.type}] Asked whether the job still stands for the newer request`, {
    context: 'background-jobs.queue',
    type: absorber.type,
    existingJobId: absorber.id,
    status: status ?? 'gone',
  });
  return !!status && ABSORBING_STATUSES.active.includes(status);
}

/**
 * Raise a waiting job to the lane the request it absorbs would have had, when
 * that lane ranks higher (#1010); never lower one. A job claimed since it was
 * read is left as it is. A failed write is logged and changes nothing else:
 * the request is still absorbed, in the lane the job already had. In the job
 * child the write is buffered.
 */
async function raiseWaitingLane(
  waiting: BackgroundJob,
  payload: Record<string, unknown>,
  options: EnqueueJobOptions | undefined,
): Promise<void> {
  if (waiting.status !== 'PENDING' && waiting.status !== 'HELD') return;
  const lane = options?.lane ?? laneForJob(waiting.type, payload);
  const wanted = priorityForLane(lane);
  if (!(waiting.priority < wanted)) return;
  const context = {
    context: 'background-jobs.queue',
    type: waiting.type,
    existingJobId: waiting.id,
    fromLane: laneForPriority(waiting.priority),
    toLane: lane,
  };
  try {
    const raised = await getRepositories().backgroundJobs.updateQueuedPriority(waiting.id, waiting.status, wanted);
    if (raised === false) {
      logger.debug(`[${waiting.type}] The waiting job was claimed or already ranks as high; lane kept`, context);
      return;
    }
    logger.debug(`[${waiting.type}] Raised the waiting job to the newer request's lane`, context);
    publishRealtime('jobs');
  } catch (error) {
    logger.warn(`[${waiting.type}] Failed to raise a waiting job's lane; it keeps its own`, {
      ...context,
      error: getErrorMessage(error),
    });
  }
}

/**
 * {@link raiseWaitingLane} for the jobs a batch of embeddings found waiting, in
 * one statement for each status and lane. Only a job that stands for the
 * request is raised, which is a held one where the request itself is.
 */
async function raiseWaitingLanes(
  inQueue: readonly BackgroundJob[],
  requests: ReadonlyMap<string, EmbeddingGeneratePayload>,
  options: EnqueueJobOptions | undefined,
): Promise<void> {
  const groups = new Map<string, { status: 'PENDING' | 'HELD'; priority: number; ids: string[] }>();
  for (const { id, type, status, payload, priority: has } of inQueue) {
    const request = requests.get((payload as { entityId?: string }).entityId ?? '');
    if (!request || (status !== 'PENDING' && status !== 'HELD')) continue;
    const priority = priorityForLane(options?.lane ?? laneForJob(type, { ...request }));
    if (has >= priority) continue;
    const group = groups.get(`${status} ${priority}`) ?? { status, priority, ids: [] };
    group.ids.push(id);
    groups.set(`${status} ${priority}`, group);
  }
  await forEachRow(groups.values(), async ({ status, priority, ids }) => {
    try {
      await getRepositories().backgroundJobs.updateQueuedPriorities(ids, status, priority);
      publishRealtime('jobs');
    } catch (error) {
      logger.warn('Embedding batch: waiting jobs could not be raised; they keep their lane', {
        jobs: ids.length, status, priority, error: getErrorMessage(error),
      });
    }
  });
}

/**
 * Ask for a job: the one way into the queue. The type's definition says whether
 * a job that is already queued takes the request in ({@link enqueueDeduped}) or
 * each request gets a job of its own. The named `enqueue…` functions below call
 * this one, and are what the rest of the code uses.
 */
export async function enqueue<T extends BackgroundJobType>(
  type: T,
  payload: JobPayloads[T],
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  const definition: JobDefinition<JobPayloads[T]> = JOB_DEFINITIONS[type];
  const withAttempts = { ...options, maxAttempts: options?.maxAttempts ?? definition.maxAttempts };
  if (isMergedJob(definition)) return enqueueDeduped(type, payload, definition.merge, withAttempts);
  logger.debug(`[${type}] Queued as a job of its own`, {
    context: 'background-jobs.queue',
    type,
    reason: definition.merge.neverMerged,
  });
  return { jobId: await enqueueJob(type, { ...payload }, withAttempts), isNew: true };
}

/**
 * Enqueue a job unless one that absorbs it is already queued, by the rule's
 * key and absorption rule. One that waits is preferred to one that runs. A rule
 * with `combine` may hand the waiting job another payload; when that job can no
 * longer take it, a new job is queued, unless the rule is `'active'` and the job
 * was claimed meanwhile: running, it still stands for the request.
 * A waiting job in a lower lane than the request would have had is raised to
 * that lane ({@link raiseWaitingLane}).
 * `options.skipDedupCheck` skips the read (for a caller that owns its own
 * in-flight set). A failed read enqueues anyway: a duplicate job is wasteful,
 * a lost one is not recoverable.
 *
 * Called with a type's own rule by {@link enqueue}, and by nothing else.
 */
export async function enqueueDeduped<P extends object>(
  type: BackgroundJobType,
  payload: P,
  rule: MergeRule<P>,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  if (!options?.skipDedupCheck) {
    try {
      const ruled = typeof rule.absorbs === 'function' ? rule.absorbs(payload) : rule.absorbs;
      const absorbs = options?.held ? 'held' : ruled;
      const scopeValue = rule.scope ? (payload as Record<string, unknown>)[rule.scope] : undefined;
      const candidates = await getRepositories().backgroundJobs.findAbsorbers(type, ABSORBING_STATUSES[absorbs], {
        ...(rule.scope && typeof scopeValue === 'string' ? { payloadField: rule.scope, payloadValue: scopeValue } : {}),
      });
      const wanted = rule.key(payload);
      const matches = candidates.filter(job => rule.key(job.payload as unknown as P) === wanted
        && (rule.mayJoin?.(payload, job.payload as unknown as P) ?? true));
      const existing = matches.find(job => job.status !== 'PROCESSING') ?? matches[0];
      const combine = options?.keepWaitingPayload ? rule.combineOlder : rule.combine;
      const combined = existing && existing.status !== 'PROCESSING'
        ? combine?.(payload, existing.payload as unknown as P) ?? null
        : null;
      if (
        existing
        && (!combined
          || await replaceWaitingPayload(existing, combined as unknown as Record<string, unknown>)
          || (absorbs === 'active' && await stillStandsForRequest(existing)))
      ) {
        await raiseWaitingLane(existing, payload as unknown as Record<string, unknown>, options);
        logger.debug(`[${type}] Reusing a queued job`, {
          context: 'background-jobs.queue',
          type,
          key: wanted,
          absorbs,
          existingJobId: existing.id,
          existingStatus: existing.status,
          payloadReplaced: combined !== null,
        });
        return { jobId: existing.id, isNew: false };
      }
    } catch (error) {
      logger.warn(`[${type}] Failed to check for existing jobs during enqueue`, {
        context: 'background-jobs.queue',
        type,
        error: getErrorMessage(error),
      });
      // Fall through and enqueue anyway.
    }
  }

  const jobId = await enqueueJob(type, payload as unknown as Record<string, unknown>, options);
  return { jobId, isNew: true };
}

/**
 * Build a job row ready to insert. The only place a `priority` is written
 * into a job row: it is the lane's value — `options.lane` when the caller
 * names one, otherwise the lane job-lanes.ts gives this type and payload.
 * Every insert path (`enqueueJob` and the `createBatch` callers) uses it.
 * `enqueue` passes the type's own number of attempts; the types inserted in
 * batches, which come straight here, have three.
 */
export function newJobRow(
  type: BackgroundJobType,
  payload: Record<string, unknown>,
  options?: EnqueueJobOptions,
): Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'> {
  const defaultLane = laneForJob(type, payload);
  const lane = options?.lane ?? defaultLane;
  if (lane !== defaultLane) {
    logger.debug('Background job lane overridden', {
      context: 'background-jobs.queue',
      type,
      lane,
      defaultLane,
    });
  }
  if (options?.held) {
    logger.debug('Background job written held', {
      context: 'background-jobs.queue',
      type,
    });
  }
  return {
    type,
    status: options?.held ? 'HELD' : 'PENDING',
    payload,
    priority: priorityForLane(lane),
    attempts: 0,
    maxAttempts: options?.maxAttempts ?? 3,
    lastError: null,
    scheduledAt: options?.scheduledAt?.toISOString() ?? new Date().toISOString(),
    startedAt: null,
    completedAt: null,
  };
}

/**
 * Enqueue a single background job
 */
export async function enqueueJob(
  type: BackgroundJobType,
  payload: Record<string, unknown>,
  options?: EnqueueJobOptions
): Promise<string> {
  const repos = getRepositories();
  const row = newJobRow(type, payload, options);

  const job = await repos.backgroundJobs.create(row);

  logger.info('Background job enqueued', { jobId: job.id, type, lane: options?.lane ?? laneForJob(type, payload) });

  // Tell every open tab the queue moved. The bus coalesces, so a batch of
  // enqueues arrives as one hint rather than one per job.
  publishRealtime('jobs');

  // Auto-start the processor when a job is enqueued
  ensureProcessorRunning();

  return job.id;
}

/**
 * Whether two live jobs read the same stretch without a user message: a chat's
 * greeting, which its own job closes with an anchor and a job handed on to it
 * does not (#1130), or an autonomous room.
 */
function shareOpenerlessStretch(a: MemoryExtractionPayload, b: MemoryExtractionPayload): boolean {
  const live = (p: MemoryExtractionPayload) =>
    memoryExtractionPassOf(p) === 'turn' && !p.turnOpenerMessageId && !p.backfill && !p.extractAfterMessageId;
  return a.chatId === b.chatId && live(a) && live(b);
}

/**
 * Whether two jobs must not run side by side: they are of one turn, or both
 * read a stretch without a user message from the same `turn` cursor. That is an
 * autonomous room's speakers, and a greeting's own job, one handed on to it
 * (#1130) and a reread of an edited greeting, which has no anchor although the
 * greeting's live job has one. A job whose turn's opener was deleted is of the
 * turn its lines joined: read beside a job of that one, they would be read twice.
 */
function runOneAtATime(first: MemoryExtractionPayload, second: MemoryExtractionPayload): boolean {
  const [a, b] = [first, second].map(p => ({ ...p, turnOpenerMessageId: currentTurnOpener(p) }));
  if (memoryExtractionKey(a) === memoryExtractionKey(b)) return true;
  // A reread reads what a live job reads, and more.
  const asLive = (p: MemoryExtractionPayload) => (p.reread && !p.extractionAnchorMessageId ? { ...p, backfill: false } : p);
  return shareOpenerlessStretch(asLive(a), asLive(b));
}

/**
 * The running job that reads this turn, or null. Asked before memories are
 * looked up, so that one which ends meanwhile has its memories among them. A
 * job whose turn lost its opener is found by either opener.
 */
export async function runningTurnExtraction(
  chatId: string,
  turn: Pick<MemoryExtractionPayload, 'turnOpenerMessageId' | 'extractionAnchorMessageId'>,
): Promise<{ jobId: string; payload: MemoryExtractionPayload; turnOpenerMessageId: string | null } | null> {
  const opener = turn.turnOpenerMessageId ?? null;
  const running = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', RUNNING, {
    payloadField: 'chatId',
    payloadValue: chatId,
  });
  for (const job of running) {
    const payload = job.payload as unknown as MemoryExtractionPayload;
    if (memoryExtractionPassOf(payload) !== 'turn') continue;
    const current = currentTurnOpener(payload);
    if ((payload.turnOpenerMessageId ?? null) !== opener && current !== opener) continue;
    if (turn.extractionAnchorMessageId && payload.extractionAnchorMessageId !== turn.extractionAnchorMessageId) continue;
    logger.debug('[MemoryExtraction] A job of the turn is running', {
      context: 'background-jobs.queue', chatId, turnOpenerMessageId: opener, jobId: job.id,
    });
    return { jobId: job.id, payload, turnOpenerMessageId: current };
  }
  return null;
}

/** How long a live turn job waits for another job of its turn before it looks again. */
const TURN_EXTRACTION_WAIT_MS = 15_000;

/**
 * When a live turn's job, or a reread of a rewritten line's turn (#1009), must
 * wait because another job of the same turn is ahead of it, the time to try
 * again; null when it may run now (#956).
 *
 * An anchored job waits too, for another speaker's in an autonomous room as well
 * ({@link runOneAtATime}). It waits only while that one runs: one due for a
 * retry leaves its line to this job, which reads from the cursor on.
 *
 * A live job reads past the chat's `turn` cursor, which a running job commits
 * only as it completes. Two jobs of one turn side by side would both read the
 * first lines and count their memories twice, so they run one at a time.
 * A reread waits so that what the job ahead writes is there to be retired
 * before the turn is read whole.
 * Ahead is a PROCESSING job that started earlier (by start, not by creation,
 * so that of two running jobs exactly one waits), or an older FAILED job that
 * will be retried. A failed read answers null: a repeated memory is better
 * than a lost one.
 */
export async function turnExtractionWaitUntil(job: BackgroundJob): Promise<Date | null> {
  const payload = job.payload as unknown as MemoryExtractionPayload;
  const live = memoryExtractionPassOf(payload) === 'turn' && !payload.backfill && !payload.extractAfterMessageId;
  if (!live && !payload.reread) return null;
  try {
    const others = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', ['PROCESSING', 'FAILED'], {
      payloadField: 'chatId',
      payloadValue: payload.chatId,
    });
    // The deletion of an opener is noted on the stored row (`joinedTurn`), which
    // the copy this job was started with can be older than.
    const own = others.find(other => other.id === job.id)?.payload as unknown as MemoryExtractionPayload | undefined;
    const mine = own?.joinedTurn ? { ...payload, joinedTurn: own.joinedTurn } : payload;
    const startOrder = (j: BackgroundJob) => `${j.startedAt ?? ''}|${j.createdAt}|${j.id}`;
    const ahead = others.filter(other => {
      const theirs = other.payload as unknown as MemoryExtractionPayload;
      if (other.id === job.id || !runOneAtATime(mine, theirs)) return false;
      const anotherSpeakers = !!mine.extractionAnchorMessageId && !!theirs.extractionAnchorMessageId
        && mine.extractionAnchorMessageId !== theirs.extractionAnchorMessageId;
      return other.status === 'PROCESSING'
        ? startOrder(other) < startOrder(job)
        : !anotherSpeakers && other.attempts < other.maxAttempts && other.createdAt < job.createdAt;
    });
    logger.debug('[MemoryExtraction] Checked for another job of the same turn', {
      context: 'background-jobs.queue',
      jobId: job.id,
      chatId: payload.chatId,
      turnOpenerMessageId: payload.turnOpenerMessageId,
      aheadJobIds: ahead.map(other => other.id),
    });
    if (ahead.length === 0) return null;
    // A job due for a retry is waited for until that retry, not polled.
    const lookFrom = Math.max(
      Date.now(),
      ...ahead.filter(other => other.status === 'FAILED').map(other => Date.parse(other.scheduledAt)),
    );
    return new Date(lookFrom + TURN_EXTRACTION_WAIT_MS);
  } catch (error) {
    logger.warn('[MemoryExtraction] Could not check for another job of the same turn; running anyway', {
      context: 'background-jobs.queue',
      jobId: job.id,
      chatId: payload.chatId,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Note on a turn job's own row how far it read its turn, for a follow-up that
 * runs after a later turn's job has moved the chat's `turn` cursor on
 * ({@link turnReadThrough}). It names every message read, not only the last,
 * which may be deleted before or after the note is written (#1127). In the job
 * child the write lands with the job's others, as it completes. An anchored job
 * notes the lines it read itself. Its anchor alone says as much only while that
 * message is in the chat, and lines can join a greeting later (#1130).
 */
export async function recordTurnReadThrough(job: BackgroundJob, messageIds: readonly string[]): Promise<void> {
  const payload = job.payload as unknown as MemoryExtractionPayload;
  if (messageIds.length === 0) return;
  await getRepositories().backgroundJobs.update(job.id, {
    payload: { ...job.payload, readThroughMessageIds: [...messageIds] },
  });
  logger.debug('[MemoryExtraction] Noted how far the job read its turn', {
    context: 'background-jobs.queue',
    jobId: job.id,
    chatId: payload.chatId,
    readThroughMessageId: messageIds.at(-1),
    messages: messageIds.length,
  });
}

/**
 * Note on an anchored job's own row that it put its turn off and read nothing.
 * Such a job otherwise counts, once completed, as having read as far as its
 * anchor ({@link turnReadThrough}), and its follow-up would read nothing.
 */
export async function recordTurnPutOff(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as MemoryExtractionPayload;
  if (!payload.extractionAnchorMessageId) return;
  await getRepositories().backgroundJobs.update(job.id, { payload: { ...job.payload, putOff: true } });
  logger.debug('[MemoryExtraction] Noted that the job put its turn off', {
    context: 'background-jobs.queue', jobId: job.id, chatId: payload.chatId,
  });
}

/**
 * How far the finished jobs of this job's turn read it: the furthest message
 * any of them noted that is still in the chat, or the version that replaced it
 * (#1127). Null when there is none. The chat has one `turn` cursor, so once a
 * later turn has moved it, it no longer says which lines of this turn were read
 * (#956).
 *
 * `from` is a message of the turn up to which it is known to be read. From the
 * further of the two it goes on over every line that follows without a gap and
 * that a finished job of any turn noted: lines read as part of a turn whose
 * opener was deleted since are in this one now (#1130). It stops at the first
 * line nobody noted, so no unread line is passed over.
 */
export async function turnReadThrough(job: BackgroundJob, from: string | null = null): Promise<string | null> {
  const payload = job.payload as unknown as MemoryExtractionPayload;
  try {
    const finished = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', ['COMPLETED'], {
      payloadField: 'chatId',
      payloadValue: payload.chatId,
    });
    const key = memoryExtractionKey(payload);
    const finishedPayloads = finished
      .map(other => other.payload as unknown as MemoryExtractionPayload)
      .filter(p => !p.putOff);
    const noted = new Set<string | null>(finishedPayloads
      .filter(p => memoryExtractionKey(p) === key || shareOpenerlessStretch(payload, p))
      // An anchored job finished before 5.0.4 noted nothing: it read as far as its anchor.
      .flatMap(p => p.readThroughMessageIds ?? [p.readThroughMessageId ?? p.extractionAnchorMessageId ?? null]));
    noted.add(from);
    noted.delete(null);
    let readThrough: string | null = null;
    if (noted.size > 0) {
      const messages = (await getRepositories().chats.getMessages(payload.chatId))
        .filter((m): m is MessageEvent => m.type === 'message');
      const live = liveSwipeVariantIds(messages);
      const standing = (m: MessageEvent) => (m.swipeGroupId && live.get(m.swipeGroupId)) || m.id;
      const notedByAny = new Set(finishedPayloads.flatMap(p => p.readThroughMessageIds ?? []));
      const readByAny = new Set(messages.filter(m => notedByAny.has(m.id)).map(standing));
      const start = messages.findLastIndex(m => noted.has(m.id));
      if (start !== -1) readThrough = standing(messages[start]);
      for (const m of start === -1 ? [] : messages.slice(start + 1)) {
        if (opensTurn(m)) break;
        if (!isAutonomousTurnAnchor(m) || standing(m) !== m.id) continue;
        if (!readByAny.has(m.id)) break;
        readThrough = m.id;
      }
    }
    logger.debug('[MemoryExtraction] Looked up how far the turn was read', {
      context: 'background-jobs.queue',
      jobId: job.id,
      chatId: payload.chatId,
      messagesNoted: noted.size,
      readThroughMessageId: readThrough,
    });
    return readThrough;
  } catch (error) {
    logger.warn('[MemoryExtraction] Could not look up how far the turn was read; reading it whole', {
      context: 'background-jobs.queue',
      jobId: job.id,
      chatId: payload.chatId,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Where the lines of a job's turn went when its opener was deleted (#1130): the
 * opener of the turn they are in now (null: the greeting), and those of them
 * still in the chat. Null when the opener was not deleted, or none is left.
 *
 * The note is on the stored row, written by the deletion
 * (`noteTurnsJoinedByDeletion`): the running job's copy of its payload can be
 * older, and so can a follow-up made from that copy, so every row of the same
 * turn is looked at. A failed read throws, and the job fails for a retry.
 */
export async function joinedTurnOf(job: BackgroundJob): Promise<JoinedTurn | null> {
  const { chatId, turnOpenerMessageId } = job.payload as unknown as MemoryExtractionPayload;
  if (!turnOpenerMessageId) return null;
  const inChat = new Set((await getRepositories().chats.getMessages(chatId)).map(m => m.id));
  if (inChat.has(turnOpenerMessageId)) return null;
  const jobs = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', BackgroundJobStatusEnum.options, {
    payloadField: 'chatId',
    payloadValue: chatId,
  });
  const joined = jobs
    .map(other => other.payload as unknown as MemoryExtractionPayload)
    .filter(p => p.turnOpenerMessageId === turnOpenerMessageId)
    .map(p => p.joinedTurn)
    // An older note can name an opener that was deleted in its turn.
    .find(j => j && (j.turnOpenerMessageId === null || inChat.has(j.turnOpenerMessageId)));
  const lineIds = joined?.lineIds.filter(id => inChat.has(id)) ?? [];
  logger.debug('[MemoryExtraction] Looked up where a deleted opener\'s turn went', {
    context: 'background-jobs.queue',
    jobId: job.id,
    chatId,
    turnOpenerMessageId,
    joinedTurnOpenerMessageId: joined?.turnOpenerMessageId,
    linesLeft: lineIds.length,
  });
  return joined && lineIds.length > 0 ? { turnOpenerMessageId: joined.turnOpenerMessageId, lineIds } : null;
}

/** Enqueue a memory extraction job: a turn, or a catch-up of a fold pass. What joins what is in its definition. */
export async function enqueueMemoryExtraction(
  payload: MemoryExtractionPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('MEMORY_EXTRACTION', payload, options)).jobId;
}

/**
 * Enqueue a Carina memory-extraction job for a single posted reference answer.
 * Works from both the main process (markup path) and the forked child (the
 * `ask_carina` tool during an autonomous-room turn): the child buffers the
 * create back to the parent, exactly as the per-turn extractor does.
 */
export async function enqueueCarinaMemoryExtraction(
  payload: CarinaMemoryExtractionPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('CARINA_MEMORY_EXTRACTION', payload, options)).jobId;
}

/** Enqueue the memory job for a machine-delivered established fact. */
export async function enqueueEstablishedFactMemories(
  payload: EstablishedFactMemoriesPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('ESTABLISHED_FACT_MEMORIES', payload, options)).jobId;
}

/** Enqueue the memories of one unmasking. */
export async function enqueueDisguiseRevealMemories(
  payload: DisguiseRevealMemoriesPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('DISGUISE_REVEAL_MEMORIES', payload, options)).jobId;
}

/**
 * Enqueue memory maintenance for one character. The request's own exemption is
 * settled here, before it can be folded into a waiting job's.
 */
export async function enqueueMemoryMaintenance(
  payload: MemoryMaintenancePayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const normalized: MemoryMaintenancePayload = { ...payload, exemptPhases: exemptPhasesOf(payload) };
  const { jobId, isNew } = await enqueue('MEMORY_MAINTENANCE', normalized, options);
  logger.debug('[Maintenance] Maintenance requested', {
    context: 'background-jobs.queue',
    characterId: payload.characterId,
    jobId,
    isNew,
    phases: normalized.phases ?? 'all',
    exemptPhases: normalized.exemptPhases,
    reason: normalized.reason,
  });
  return jobId;
}

/**
 * One maintenance job per listed character, each deduped per character.
 * Returns every job id, new or widened, without duplicates.
 *
 * Each character's waiting job is read just before it is widened, never once
 * for the batch: the first job queued wakes the claimer, which may take a job
 * further down the list.
 */
export async function enqueueMemoryMaintenanceMany(
  characterIds: readonly string[],
  payload: Omit<MemoryMaintenancePayload, 'characterId'>,
  options?: EnqueueJobOptions
): Promise<string[]> {
  const ids = await mapRows(characterIds, (characterId) => enqueueMemoryMaintenance({ ...payload, characterId }, options));
  return [...new Set(ids)];
}

/**
 * One maintenance job per live character the user owns (each deduped per
 * character). Returns every job id, new or widened.
 */
export async function enqueueMemoryMaintenanceForUser(
  payload: Omit<MemoryMaintenancePayload, 'characterId'>,
  options?: EnqueueJobOptions
): Promise<string[]> {
  const characters = await getRepositories().characters.findAll();
  const live = characters.filter(c => !c.archivedAt).map(c => c.id);
  const ids = await enqueueMemoryMaintenanceMany(live, payload, options);
  logger.debug('[Maintenance] User-wide run fanned out per character', {
    reason: payload.reason,
    characters: live.length,
    jobs: ids.length,
  });
  return ids;
}

/**
 * Enqueue a head-and-shoulders backfill job for a character. Callers may raise
 * `maxAttempts`, so that a cold job child (provider not yet ready) retries
 * instead of giving up.
 */
export async function enqueueCharacterHeadShouldersBackfill(
  payload: CharacterHeadShouldersBackfillPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  return enqueue('CHARACTER_HEADSHOULDERS_BACKFILL', payload, options);
}

/**
 * Enqueue a per-chat memory regeneration job. The regenerate-all job passes
 * `keepWaitingPayload`; the type's definition says why.
 */
export async function enqueueMemoryRegenerateChat(
  payload: MemoryRegenerateChatPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('MEMORY_REGENERATE_CHAT', payload, options)).jobId;
}

/**
 * Enqueue the regenerate-all fan-out job.
 *
 * The HTTP handler returns immediately after this; the actual chat
 * enumeration and per-chat enqueues happen inside the background job.
 */
export async function enqueueMemoryRegenerateAll(
  payload: MemoryRegenerateAllPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  return enqueue('MEMORY_REGENERATE_ALL', payload, options);
}

/**
 * Enqueue the conversation-summary regeneration job.
 *
 * Re-mirrors every summarized chat's context summary into its participant
 * character vaults (a backfill for the files the Commonplace Book's
 * relevant-conversations retrieval depends on, and a repair after format
 * changes). The HTTP handler returns immediately; the enumeration + per-chat
 * vault writes happen inside the background job.
 */
export async function enqueueRegenerateConversationSummaries(
  options?: EnqueueJobOptions,
): Promise<DedupedEnqueueResult> {
  return enqueue('REGENERATE_CONVERSATION_SUMMARIES', {}, options);
}

/** Enqueue a context summary job. */
export async function enqueueContextSummary(
  payload: ContextSummaryPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('CONTEXT_SUMMARY', payload, options)).jobId;
}

/** Enqueue a title update job. */
export async function enqueueTitleUpdate(
  payload: TitleUpdatePayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('TITLE_UPDATE', payload, options)).jobId;
}

/** Enqueue an LLM log cleanup job. */
export async function enqueueLLMLogCleanup(
  payload: LLMLogCleanupPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('LLM_LOG_CLEANUP', payload, options)).jobId;
}

/**
 * Enqueue an autonomous-room turn job (4.6 Private Character Rooms).
 *
 * Each turn re-enqueues itself if the run is still alive. The handler's
 * stale-run guard uses `payload.runId` against `chats.currentRunId` to drop
 * jobs left behind by superseded runs. No dedup here: multiple in-flight
 * turn jobs for the same chat is exactly the failure mode the guard catches.
 */
export async function enqueueAutonomousRoomTurn(
  payload: AutonomousRoomTurnPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('AUTONOMOUS_ROOM_TURN', payload, options)).jobId;
}

/**
 * Enqueue the autonomous-room scheduler tick (4.6 Private Character Rooms).
 * Called once per minute by the parent-process timer in
 * `lib/background-jobs/scheduled-autonomous-rooms.ts`.
 */
export async function enqueueAutonomousRoomScheduleTick(
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('AUTONOMOUS_ROOM_SCHEDULE_TICK', {}, options)).jobId;
}

/**
 * Result of enqueueing an embedding generate job
 */
export interface EmbeddingGenerateEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Enqueue an embedding generate job, unless a job for the same entity already
 * stands for it ({@link EMBEDDING_GENERATE_ABSORBS}): a queued one always, a
 * running one for a document-store chunk only. The lane follows the entity
 * type (job-lanes.ts).
 *
 * When the profile needs an API key and has none (#648), the job is written
 * HELD until a key is saved (`releaseEmbeddingJobsAwaitingKey`), with one
 * info line, and only a job already held for the same entity absorbs it.
 */
export async function enqueueEmbeddingGenerate(
  payload: EmbeddingGeneratePayload,
  options?: EnqueueJobOptions
): Promise<EmbeddingGenerateEnqueueResult> {
  const held = options?.held ?? (await embeddingProfilesAwaitingKey([payload.profileId])).has(payload.profileId);
  const result = await enqueue('EMBEDDING_GENERATE', payload, held ? { ...options, held: true } : options);
  if (held && result.isNew) {
    logger.info('[EmbeddingGenerate] Held until the embedding profile has an API key', {
      context: 'background-jobs.queue',
      jobId: result.jobId,
      profileId: payload.profileId,
      entityType: payload.entityType,
      entityId: payload.entityId,
    });
  }
  return result;
}

/**
 * Enqueue `EMBEDDING_GENERATE` jobs for many entities at once: one read of the
 * jobs they have in the queue, one batch insert. An entity whose job already
 * stands for the request is skipped, by the rule `enqueueEmbeddingGenerate`
 * applies one at a time ({@link EMBEDDING_GENERATE_ABSORBS}), and that job is
 * raised to the lane of the request (#1010); an entity whose
 * profile needs an API key and has none is written HELD (#648). Returns the
 * ids of the jobs created (skipped entities add none), so its length is the
 * number actually queued.
 */
export async function enqueueEmbeddingGenerateMany(
  payloads: readonly EmbeddingGeneratePayload[],
  options?: EnqueueJobOptions
): Promise<string[]> {
  if (payloads.length === 0) return [];
  const repos = getRepositories();
  // An entity whose profile needs an API key and has none is written HELD
  // (#648), and only a held job stands for it, as in enqueueEmbeddingGenerate.
  const awaitingKey = options?.held
    ? new Set(payloads.map((p) => p.profileId))
    : await embeddingProfilesAwaitingKey(payloads.map((p) => p.profileId));
  const isHeldPayload = (p: EmbeddingGeneratePayload): boolean => awaitingKey.has(p.profileId);
  // Running jobs are read only when some entity in the batch lets one absorb
  // its request, held jobs only when some entity is held. A failed read
  // enqueues the whole batch, as enqueueDeduped does: a duplicate job is
  // wasteful, a lost one is not recoverable.
  const runningCounts = payloads.some((p) => !isHeldPayload(p) && EMBEDDING_GENERATE_ABSORBS[p.entityType] === 'active');
  const anyHeld = payloads.some(isHeldPayload);
  const statuses: BackgroundJobStatus[] = [
    'PENDING',
    ...(runningCounts ? RUNNING : []),
    ...(anyHeld ? ['HELD' as const] : []),
  ];
  let inQueue: BackgroundJob[] = [];
  try {
    inQueue = await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', statuses, {
      payloadField: 'entityId',
      payloadValues: payloads.map((p) => p.entityId),
    });
  } catch (error) {
    logger.warn('Embedding batch: could not read queued jobs; enqueueing every entity', {
      requested: payloads.length,
      error: getErrorMessage(error),
    });
  }
  const queued = new Set<string>();
  const running = new Set<string>();
  const heldInQueue = new Set<string>();
  for (const job of inQueue) {
    const entityId = (job.payload as { entityId?: unknown } | null)?.entityId;
    if (typeof entityId !== 'string') continue;
    (job.status === 'PROCESSING' ? running : job.status === 'HELD' ? heldInQueue : queued).add(entityId);
  }
  await raiseWaitingLanes(inQueue, new Map(payloads.map((p) => [p.entityId, p])), options);
  const seen = new Set<string>();
  const fresh = payloads.filter((p) => {
    if (seen.has(p.entityId)) return false;
    if (isHeldPayload(p)) {
      if (heldInQueue.has(p.entityId)) return false;
    } else {
      if (queued.has(p.entityId)) return false;
      if (EMBEDDING_GENERATE_ABSORBS[p.entityType] === 'active' && running.has(p.entityId)) return false;
    }
    seen.add(p.entityId);
    return true;
  });
  if (fresh.length === 0) {
    logger.debug('Embedding batch: every entity already has a job', { requested: payloads.length });
    return [];
  }
  const heldCount = fresh.filter(isHeldPayload).length;
  const jobIds = await repos.backgroundJobs.createBatch(
    fresh.map((payload) => newJobRow(
      'EMBEDDING_GENERATE',
      payload as unknown as Record<string, unknown>,
      isHeldPayload(payload) ? { ...options, held: true } : options,
    ))
  );
  // One line for the batch; when it holds jobs it says so and why.
  logger.info(
    heldCount > 0
      ? '[EmbeddingGenerate] Embedding generate batch enqueued, held until its embedding profile has an API key'
      : 'Embedding generate batch enqueued',
    {
      lane: options?.lane ?? 'by entity type',
      requested: payloads.length,
      queued: jobIds.length,
      alreadyQueued: payloads.length - fresh.length,
      ...(heldCount > 0 ? { held: heldCount, profilesAwaitingKey: [...awaitingKey] } : {}),
    },
  );
  if (jobIds.length > 0) {
    publishRealtime('jobs');
    ensureProcessorRunning();
  }
  return jobIds;
}

/** Enqueue an embedding refit job (TF-IDF vocabulary rebuild). */
export async function enqueueEmbeddingRefit(
  payload: EmbeddingRefitPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('EMBEDDING_REFIT', payload, options)).jobId;
}

/** Enqueue an embedding reindex all job. */
export async function enqueueEmbeddingReindexAll(
  payload: EmbeddingReindexAllPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('EMBEDDING_REINDEX_ALL', payload, options)).jobId;
}

/**
 * Enqueue an embedding re-apply-profile job (Matryoshka slice + renormalize).
 * Pure local rewrite — no provider call. Use after editing a profile's
 * truncateToDimensions to migrate the existing corpus.
 */
export async function enqueueEmbeddingReapplyProfile(
  payload: EmbeddingReapplyProfilePayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return (await enqueue('EMBEDDING_REAPPLY_PROFILE', payload, options)).jobId;
}

/**
 * Result of enqueueing a story background job
 */
export interface StoryBackgroundEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/** Enqueue a story background generation job. */
export async function enqueueStoryBackgroundGeneration(
  payload: StoryBackgroundGenerationPayload,
  options?: EnqueueJobOptions
): Promise<StoryBackgroundEnqueueResult> {
  return enqueue('STORY_BACKGROUND_GENERATION', payload, options);
}

/**
 * Batch enqueue per-turn memory extraction jobs.
 *
 * Used by the "queue memories for this entire chat" UI action and by the
 * SillyTavern import path. Caller supplies one entry per turn — either a
 * USER turn-opener message ID (salon chats), null (greeting-only), or a
 * `{ turnOpenerMessageId, extractionAnchorMessageId }` object (autonomous
 * chats, where the anchor is the ASSISTANT message that closes the turn
 * and keeps each speaker's job distinct in the dedupe table). The handler
 * rebuilds the transcript from chat state at execution time, so this
 * enqueue API doesn't need the per-turn message contents.
 */
export type MemoryExtractionBatchEntry =
  | string
  | null
  | {
      turnOpenerMessageId: string | null;
      extractionAnchorMessageId?: string | null;
      /** Read past this message (an autonomous room's previous anchor; bug 245). */
      extractAfterMessageId?: string | null;
    };

export async function enqueueMemoryExtractionBatch(
  chatId: string,
  connectionProfileId: string,
  entries: MemoryExtractionBatchEntry[],
  options?: EnqueueJobOptions
): Promise<string[]> {
  if (entries.length === 0) {
    return [];
  }

  const repos = getRepositories();

  const jobs = entries.map((entry) => {
    const turnOpenerMessageId =
      typeof entry === 'object' && entry !== null ? entry.turnOpenerMessageId : entry;
    const extractionAnchorMessageId =
      typeof entry === 'object' && entry !== null ? entry.extractionAnchorMessageId ?? null : null;
    const extractAfterMessageId =
      typeof entry === 'object' && entry !== null ? entry.extractAfterMessageId ?? null : null;
    return newJobRow('MEMORY_EXTRACTION', {
      chatId,
      turnOpenerMessageId,
      extractionAnchorMessageId,
      ...(extractAfterMessageId ? { extractAfterMessageId } : {}),
      connectionProfileId,
      // Every batch rebuilds history (queue-memories, SillyTavern import),
      // which also puts it in the backfill lane.
      backfill: true,
    }, options);
  });

  const jobIds = await repos.backgroundJobs.createBatch(jobs);

  logger.info('Memory extraction batch enqueued', {
    chatId,
    lane: options?.lane ?? 'backfill',
    jobCount: jobIds.length,
  });

  if (jobIds.length > 0) {
    publishRealtime('jobs');
    ensureProcessorRunning();
  }

  return jobIds;
}

/**
 * Get the status of a job
 */
export async function getJobStatus(jobId: string) {
  const repos = getRepositories();
  return repos.backgroundJobs.findById(jobId);
}

/**
 * Get queue statistics
 */
export async function getQueueStats(): Promise<QueueStats> {
  const repos = getRepositories();
  return repos.backgroundJobs.getStats();
}

/**
 * Get active (PENDING + PROCESSING) job counts grouped by type
 */
export async function getActiveCountsByType(): Promise<Record<string, number>> {
  const repos = getRepositories();
  return repos.backgroundJobs.getActiveCountsByType();
}

/**
 * Get active (PENDING + PROCESSING) job counts grouped by activity kind,
 * merged with non-job work currently registered in the activity registry,
 * and the failed jobs (FAILED, attempts left) of each kind.
 *
 * This is what the toolbar chips read: a chip stays lit for the whole span of
 * the work it names, whether that work is a queued job or something running
 * inline in a request, and shows a failure while any of its jobs waits to be
 * retried. Inline work has no failure count: a failed inline call is reported
 * where it was made.
 */
export async function getActivitySnapshot(): Promise<{
  active: Record<ActivityKind, number>;
  started: Record<ActivityKind, number>;
  failed: Record<ActivityKind, number>;
}> {
  const repos = getRepositories();
  const jobCounts = await repos.backgroundJobs.getActiveCountsByKind();
  const failed = await repos.backgroundJobs.getFailedCountsByKind();
  const inline = getActivityCounts();

  const active = emptyActivityCounts();
  for (const kind of ACTIVITY_KINDS) {
    active[kind] = jobCounts[kind] + inline[kind];
  }

  return { active, started: getActivityStartTotals(), failed };
}

/**
 * Cancel a pending job
 */
export async function cancelJob(jobId: string): Promise<boolean> {
  const repos = getRepositories();
  const cancelled = await repos.backgroundJobs.cancel(jobId);
  if (cancelled) publishRealtime('jobs');
  return cancelled;
}

/**
 * Get pending jobs for a chat
 */
export async function getPendingJobsForChat(chatId: string) {
  const repos = getRepositories();
  return repos.backgroundJobs.findPendingForChat(chatId);
}

/**
 * Enqueue a character avatar generation job. An automatic refresh
 * (`awaitingTurn`) is written HELD until the chat's next turn
 * ({@link releaseHeldAvatarRefreshes}).
 */
export async function enqueueCharacterAvatarGeneration(
  payload: CharacterAvatarGenerationPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  const held = payload.awaitingTurn === true;
  const result = await enqueue('CHARACTER_AVATAR_GENERATION', payload, held ? { ...options, held: true } : options);
  logger.info(result.isNew ? '[CharacterAvatar] Avatar generation job enqueued' : '[CharacterAvatar] Reusing existing pending job', {
    context: 'background-jobs.queue',
    chatId: payload.chatId,
    characterId: payload.characterId,
    jobId: result.jobId,
    awaitingTurn: held,
  });
  return result;
}

/** The chat's avatar refreshes still held for its next turn (status HELD). */
async function findHeldAvatarRefreshes(chatId: string): Promise<BackgroundJob[]> {
  const jobs = await getRepositories().backgroundJobs.findAbsorbers(
    'CHARACTER_AVATAR_GENERATION',
    ['HELD'],
    { payloadField: 'chatId', payloadValue: chatId },
  );
  logger.debug('[CharacterAvatar] Read the avatar refreshes held for the next turn', {
    context: 'background-jobs.queue',
    chatId,
    held: jobs.length,
  });
  return jobs;
}

/**
 * A turn was triggered in this chat: release every avatar refresh held for it
 * (HELD → PENDING, scheduled now) so they run now, side by side, and land in
 * the conversation as they finish. Returns how many were released, counted
 * from the read: in the job child (an autonomous room's turn) the release is
 * a buffered write whose return is `undefined`. Never throws.
 */
export async function releaseHeldAvatarRefreshes(chatId: string): Promise<number> {
  try {
    const held = await findHeldAvatarRefreshes(chatId);
    if (held.length === 0) return 0;
    const repos = getRepositories();
    for (const job of held) {
      await repos.backgroundJobs.markReleasedFromHold(job.id);
    }
    logger.info('[CharacterAvatar] Released avatar refreshes held for the next turn', {
      context: 'background-jobs.queue',
      chatId,
      released: held.length,
      characterIds: held.map(job => (job.payload as { characterId?: string }).characterId),
    });
    publishRealtime('jobs');
    ensureProcessorRunning();
    return held.length;
  } catch (error) {
    logger.warn('[CharacterAvatar] Failed to release held avatar refreshes', {
      context: 'background-jobs.queue',
      chatId,
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/** Enqueue a picture of one wardrobe item, on behalf of a wardrobe tool. */
export async function enqueueWardrobeItemImageGeneration(
  payload: WardrobeItemImageGenerationPayload,
): Promise<DedupedEnqueueResult> {
  const result = await enqueue('WARDROBE_ITEM_IMAGE_GENERATION', payload);
  logger.info(result.isNew ? '[WardrobeItemImage] Wardrobe item image job enqueued' : '[WardrobeItemImage] Reusing existing pending job', {
    context: 'background-jobs.queue',
    chatId: payload.chatId,
    characterId: payload.characterId,
    itemId: payload.itemId,
    jobId: result.jobId,
  });
  return result;
}

/**
 * Enqueue a wardrobe outfit announcement job, fire-and-forget.
 *
 * Originally this scheduled the announcement an entire minute out so a flurry
 * of small slot edits could collapse into a single Aurora message. With the
 * Wardrobe dialog's "Wear this" gesture committing whole compositions in one
 * shot, the operator expects the announcement (and avatar regen) to land
 * promptly.
 */
export async function enqueueWardrobeOutfitAnnouncement(
  payload: WardrobeOutfitAnnouncementPayload,
): Promise<DedupedEnqueueResult> {
  const scheduledAt = new Date();
  const result = await enqueue('WARDROBE_OUTFIT_ANNOUNCEMENT', payload, { scheduledAt });
  logger.info(result.isNew ? '[WardrobeAnnouncement] Announcement job enqueued' : '[WardrobeAnnouncement] Pending announcement reused', {
    context: 'background-jobs.queue',
    chatId: payload.chatId,
    characterId: payload.characterId,
    jobId: result.jobId,
    ...(result.isNew ? { scheduledAt: scheduledAt.toISOString() } : {}),
  });
  return result;
}

/**
 * Start a job an operator asked for by hand (`POST /api/v1/system/jobs`). Only
 * the types in `OPERATOR_JOB_PAYLOAD_SCHEMAS` are accepted, each already
 * parsed by its schema, and each goes through its own enqueue function, so
 * the type's dedupe rule and attempt limit apply as they do for any other
 * caller. The record is total over the listed types: a type added to the
 * list without an entry here is a type error.
 */
const OPERATOR_JOB_ENQUEUERS: {
  [T in OperatorJobType]: (payload: OperatorJobPayload<T>, options?: EnqueueJobOptions) => Promise<string>;
} = {
  // No payload: the handler reads both retentions from the saved settings.
  LLM_LOG_CLEANUP: (_payload, options) => enqueueLLMLogCleanup({}, options),
  EMBEDDING_REFIT: (payload, options) => enqueueEmbeddingRefit(payload, options),
  EMBEDDING_REINDEX_ALL: (payload, options) => enqueueEmbeddingReindexAll(payload, options),
  EMBEDDING_REAPPLY_PROFILE: (payload, options) => enqueueEmbeddingReapplyProfile(payload, options),
  CONVERSATION_RENDER: async (payload, options) => (await enqueueConversationRender(payload, options)).jobId,
  REGENERATE_CONVERSATION_SUMMARIES: async (_payload, options) =>
    (await enqueueRegenerateConversationSummaries(options)).jobId,
};

/** Queue a hand-started job of a listed type; returns its id (or the id of the queued job that absorbs it). */
export async function enqueueOperatorJob<T extends OperatorJobType>(
  type: T,
  payload: OperatorJobPayload<T>,
  options?: EnqueueJobOptions,
): Promise<string> {
  logger.debug('Operator job requested', {
    context: 'background-jobs.queue',
    type,
    lane: options?.lane ?? 'by job type',
    maxAttempts: options?.maxAttempts ?? 'by job type',
  });
  const enqueue = OPERATOR_JOB_ENQUEUERS[type] as (
    payload: OperatorJobPayload<T>,
    options?: EnqueueJobOptions,
  ) => Promise<string>;
  return enqueue(payload, options);
}

/**
 * Reap finished background jobs using the per-status retention windows from
 * `lib/background-jobs/maintenance/retention-constants.ts`: COMPLETED jobs
 * after the short window, DEAD jobs after the longer one. PENDING/PROCESSING/
 * FAILED/PAUSED/HELD are left untouched. Called by the daily maintenance tick.
 */
export async function cleanupFinishedJobs(): Promise<{ completed: number; dead: number }> {
  const repos = getRepositories();
  const completedOlderThan = retentionCutoff(COMPLETED_JOB_RETENTION_DAYS);
  const deadOlderThan = retentionCutoff(DEAD_JOB_RETENTION_DAYS);
  return repos.backgroundJobs.cleanupOldJobsByStatus(completedOlderThan, deadOlderThan);
}

/**
 * Re-rank queued rows whose `priority` is not a lane value: rows an older
 * build stamped 10, 0, -1 or -2, or a lane a later release retired. Each takes
 * the default lane of its type and payload. A row already on a lane value is
 * never touched, so a `lane` override is never undone. Runs once when the
 * dispatcher starts, in the parent, before the first claim; normally it finds
 * nothing and writes nothing. Returns how many rows it re-ranked.
 */
export async function normalizeJobPriorities(): Promise<number> {
  const repos = getRepositories();
  const lanePriorities = JOB_LANES.map(lane => LANE_PRIORITY[lane]);
  const rows = await repos.backgroundJobs.findQueuedOffLane(lanePriorities);

  const idsByLane = new Map<JobLane, string[]>();
  let skipped = 0;
  for (const row of rows) {
    // A type this build no longer knows is not this pass's concern.
    if (!BackgroundJobTypeEnum.safeParse(row.type).success) {
      skipped++;
      continue;
    }
    const lane = laneForJob(row.type as BackgroundJobType, row.payload);
    const ids = idsByLane.get(lane);
    if (ids) ids.push(row.id);
    else idsByLane.set(lane, [row.id]);
  }

  let changed = 0;
  const perLane: Partial<Record<JobLane, number>> = {};
  for (const [lane, ids] of idsByLane) {
    const count = await repos.backgroundJobs.setPriorityForIds(ids, priorityForLane(lane));
    perLane[lane] = count;
    changed += count;
  }

  if (changed > 0) {
    logger.info('Re-ranked queued jobs into lanes', { context: 'background-jobs.queue', changed, perLane, skipped });
  } else {
    logger.debug('No queued jobs needed re-ranking', { context: 'background-jobs.queue', found: rows.length, skipped });
  }
  return changed;
}
