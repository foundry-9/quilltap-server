/**
 * Background Job Queue Service
 *
 * Provides functions to enqueue background jobs for processing.
 * Jobs are stored in the database and processed by the job processor.
 */

import type { z } from 'zod';
import { getRepositories } from '@/lib/repositories/factory';
import { BackgroundJobStatusEnum, BackgroundJobType, BackgroundJobTypeEnum, type BackgroundJob, type BackgroundJobStatus, type MessageEvent } from '@/lib/schemas/types';
import { RUNNING } from '@/lib/schemas/job-status-sets';
import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type {
  OperatorJobPayload,
  OperatorJobType,
  ConversationRenderPayloadSchema,
  EmbeddingReapplyProfilePayloadSchema,
  EmbeddingRefitPayloadSchema,
  EmbeddingReindexAllPayloadSchema,
} from '@/lib/schemas/job.types';
import { MAINTENANCE_PHASES, type MaintenancePhase, type MaintenanceReason, type MaintenanceRunSettings } from '@/lib/memory/maintenance/types';
import type { QueueStats } from '@/lib/database/repositories';
import { currentTurnOpener, type JoinedTurn } from '@/lib/database/repositories/background-jobs.repository';
import type { RevealMemoryRequest } from '@/lib/disguises/reveal-memories';
import { ensureProcessorRunning } from './processor';
import { ACTIVITY_KINDS, emptyActivityCounts, type ActivityKind } from './activity-kinds';
import { getActivityCounts, getActivityStartTotals } from './activity-registry';
import { publishRealtime } from '@/lib/realtime/bus';
import {
  JOB_LANES,
  LANE_PRIORITY,
  isOpenEndedTurnExtraction,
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
import { yieldToEventLoop } from '@/lib/utils/sleep';

/**
 * Options for creating a job
 */
export interface EnqueueJobOptions {
  /** Run in this lane instead of the job's default. See job-lanes.ts for when. */
  lane?: JobLane;
  /** Maximum number of retry attempts (default: 3) */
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
   * the waiting job it is merged into: that one keeps its payload as it is
   * (`DedupeRule.replaces` is not asked).
   */
  keepWaitingPayload?: boolean;
}

/**
 * Payload for per-turn memory extraction job.
 *
 * The handler rebuilds the TurnTranscript from chat state at execution time
 * (the chat is the source of truth — pre-serialising the transcript into
 * the job would just stale faster than the job drains). Dedup is keyed on
 * (chatId, turnOpenerMessageId, extractionAnchorMessageId, pass, cursor): the first
 * response of a turn enqueues the job; subsequent responses in the same
 * turn no-op against the job while it waits, and queue a follow-up for the
 * new lines once it is running (#956). The anchor field lets
 * autonomous chats (no USER openers) key each character's turn distinctly
 * — without it, every autonomous trigger would dedupe to (chatId, null).
 */
export interface MemoryExtractionPayload {
  chatId: string;
  /**
   * USER message ID that opened this turn. May be null for greeting-only,
   * continue/nudge turns, and autonomous chats where there's no fresh user
   * input — the handler skips the user-pass and runs only the self /
   * inter-character passes.
   */
  turnOpenerMessageId: string | null;
  /**
   * Optional terminal anchor: the ASSISTANT message ID that marks the end
   * of this turn's transcript window. When set, buildTurnTranscript stops
   * after collecting the message whose id matches, and the queue dedupes
   * on (chatId, turnOpenerMessageId, extractionAnchorMessageId) instead
   * of just the first two fields.
   *
   * Set this for autonomous chats so each speaker's turn becomes its own
   * job; leave undefined for normal salon chats where turnOpenerMessageId
   * is unique per turn already.
   */
  extractionAnchorMessageId?: string | null;
  /**
   * Lines at or before this message are context, not material (bug 245).
   * Set by a regenerate for an autonomous room (the previous speaker's
   * anchor); a live job leaves it unset and reads the chat's `turn` cursor.
   */
  extractAfterMessageId?: string | null;
  /**
   * Written by the job on its own row as it completes, never by an enqueue:
   * the messages of the turn it read, in the chat's order
   * ({@link recordTurnReadThrough}).
   */
  readThroughMessageIds?: string[];
  /**
   * Written by an anchored job on its own row, never by an enqueue, when it
   * leaves its turn to a follow-up ({@link recordTurnPutOff}).
   */
  putOff?: boolean;
  /**
   * Written on the stored rows, never by an enqueue, when the turn's opener is
   * deleted and lines of the turn stay: where they went ({@link joinedTurnOf}).
   */
  joinedTurn?: JoinedTurn;
  /** @deprecated Rows finished before 5.0.3: only the last line read. */
  readThroughMessageId?: string;
  connectionProfileId: string;
  /**
   * The grain (memory refactor §3.7): `'turn'` (the default) runs the turn
   * passes over the turn the opener/anchor locate; `'other-fold'` and
   * `'episode-fold'` are a fold pass's catch-up over the chat's backlog past
   * that pass's cursor (enqueued by the daily maintenance sweep, a regenerate,
   * or a catch-up job that left slices unread).
   */
  pass?: MemoryExtractionPass;
  /**
   * Catch-ups: the cursor position the job was enqueued at — part of its
   * dedupe key, so a continuation never collapses into the job that enqueued
   * it. The job always reads the live cursor.
   */
  cursor?: string | null;
  /** Catch-ups: run even if the chat is not idle (a regenerate wants it now). */
  ignoreIdle?: boolean;
  /** `pass: 'scene-close'`: the close whose confirmed items the pass admits (no model call). */
  sceneCloseId?: string | null;
  /**
   * `pass: 'episode-fold'` only: write the automatic episodes again for one
   * stretch a removed scene close covered, leaving the chat's episode cursor
   * where it is (it has already read past the stretch). See
   * {@link EpisodeRangePayload}.
   */
  episodeRange?: EpisodeRangePayload | null;
  /**
   * A rebuild of history (regenerate, queue-memories, SillyTavern import), not
   * live conversation: the extraction rate limit does not apply to it, and its
   * inserts do not count towards it. Without this a 100-turn regenerate would
   * hit the hourly cap after a handful of turns and lose every later turn.
   */
  backfill?: boolean;
  /**
   * Set beside `backfill` when a line of the turn was rewritten and its
   * memories are to be formed again. See {@link TurnRereadPayload}.
   */
  reread?: TurnRereadPayload;
  /** @deprecated Rows queued before Phase D: `pass: 'other-fold'`. Read by {@link memoryExtractionPassOf} only. */
  foldOtherCatchup?: boolean;
  /** @deprecated Rows queued before Phase D: `ignoreIdle`. */
  foldOtherIgnoreIdle?: boolean;
  /** @deprecated Rows queued before Phase D: `pass: 'episode-fold'`. */
  foldEpisodeCatchup?: boolean;
}

/**
 * Marks a turn extraction asked for by an edited line or a swipe re-roll
 * (#1009). The turn is read whole and exactly once, so such a request takes
 * the place of a waiting job of the turn, waits for a running one, and retires
 * what that one wrote before it reads (`retireTurnMemoriesBeforeReread`,
 * `lib/services/chat-message/message-edit-impact.ts`).
 */
export interface TurnRereadPayload {
  /** The rewritten lines: the edited message, or the variant a re-roll replaced. */
  messageIds: string[];
  /** Why the old memories go, for `retireMemories`. */
  reason: 'message-edit' | 'swipe-regenerate';
}

/**
 * The stretch a removed scene close covered, to be given its automatic
 * episodes again by a one-off ranged `episode-fold` job
 * (`runRemovedStretchEpisodes`, `lib/scene-close/pass.ts`). The chat's
 * episode cursor is not read or moved; a continuation carries the message it
 * has read through as its new `afterMessageId`.
 */
export interface EpisodeRangePayload {
  /** The removed close, for the logs. */
  sceneCloseId: string;
  /** Read after this message; null for the start of the chat. */
  afterMessageId: string | null;
  /** Read through this message (the removed close's last). */
  throughMessageId: string;
  /** Holders that still keep automatic episodes inside the stretch: none are written for them. */
  skipCharacterIds: string[];
}

// The grain lives with the lane table, which ranks an extraction by it.
export { memoryExtractionPassOf, type MemoryExtractionPass };

/**
 * Payload for a Carina memory-extraction job.
 *
 * Unlike the per-turn extractor, a Carina exchange is a single isolated Q&A:
 * the answerer (who may not even be a chat participant) is asked a question and
 * posts a `systemSender: 'carina'` reference answer. That message is excluded
 * from the normal per-turn transcript (every systemSender message is), so its
 * memories are formed through this dedicated path instead. The handler keys on
 * the posted carina message — its `content` is the answer, its
 * `carinaMeta.question` the prompt — and runs a one-slice SELF extraction for
 * the answerer.
 */
export interface CarinaMemoryExtractionPayload {
  chatId: string;
  /** The posted Carina reference-answer message (systemSender 'carina'). */
  carinaMessageId: string;
  /** The answerer character whose SELF memories this exchange forms. */
  answererId: string;
  /** Connection profile to source the cheap-LLM extractor from. */
  connectionProfileId: string;
}

/**
 * Payload for an established-fact memory job. A machine-delivered established
 * fact (a Host row, `systemKind: 'established-fact'`) has no speaker for LLM
 * extraction to interpret, so the handler admits it verbatim as one MANUAL
 * memory per non-removed LLM seat — absent and silent seats included.
 */
export interface EstablishedFactMemoriesPayload {
  chatId: string;
  /** The posted Host fact row. Its `content` is the fact. */
  messageId: string;
}

/**
 * Payload for the memories of an unmasking: each named character admits `text`
 * about the wearer as one MANUAL memory.
 */
export type DisguiseRevealMemoriesPayload = RevealMemoryRequest;

/**
 * Payload for context summary job
 */
export interface ContextSummaryPayload {
  chatId: string;
  connectionProfileId: string;
  forceRegenerate?: boolean;
}

/**
 * Payload for title update job
 */
export interface TitleUpdatePayload {
  chatId: string;
  connectionProfileId: string;
  currentInterchange: number;
}

/**
 * Payload for the LLM log cleanup job: empty. The job prunes the LLM logs and
 * the characters' Log by the settings as they are when it runs. A job queued
 * by a build before 5.1 can carry `llmRetentionDays`, `logRetentionDays` or
 * `retentionDays`; the handler ignores them.
 */
export type LLMLogCleanupPayload = Record<string, never>;

/**
 * Payload for embedding generate job
 */
export interface EmbeddingGeneratePayload {
  /** Type of entity being embedded */
  entityType: 'MEMORY' | 'CONVERSATION_CHUNK' | 'HELP_DOC' | 'MOUNT_CHUNK';
  /** ID of the entity (memory ID, conversation chunk ID, or help doc ID) */
  entityId: string;
  /** ID of the character (for memories) */
  characterId?: string;
  /** ID of the embedding profile to use */
  profileId: string;
  /** Chat ID (for conversation chunks) */
  chatId?: string;
}

/**
 * Payload for embedding refit job (TF-IDF vocabulary rebuild). Inferred from
 * its schema, which `POST /api/v1/system/jobs` also parses with.
 */
export type EmbeddingRefitPayload = z.infer<typeof EmbeddingRefitPayloadSchema>;

/**
 * Payload for embedding reindex all job. `scope` defaults to `'all'`: wipe and
 * re-embed every memory, conversation chunk and help doc (the manual
 * "Re-embed Everything" path after a model swap). `'mismatched-dim'`
 * re-embeds only rows whose stored embedding dim differs from the profile's
 * target dim (`truncateToDimensions ?? dimensions`), to clean up orphans a
 * previous model left without paying for a full reindex; it does not delete
 * vector stores or cancel in-flight jobs. Inferred from its schema.
 */
export type EmbeddingReindexAllPayload = z.infer<typeof EmbeddingReindexAllPayloadSchema>;

/**
 * Payload for embedding re-apply-profile job (Matryoshka slice + renormalize).
 * Inferred from its schema.
 */
export type EmbeddingReapplyProfilePayload = z.infer<typeof EmbeddingReapplyProfilePayloadSchema>;

/**
 * Payload for story background generation job
 */
export interface StoryBackgroundGenerationPayload {
  /** Chat ID to generate background for */
  chatId: string;
  /** Image profile ID to use for generation */
  imageProfileId: string;
  /** Character IDs participating in the chat */
  characterIds: string[];
  /** Optional scene context (e.g., chat title or summary) */
  sceneContext?: string;
  /** Optional project ID if the chat belongs to a project */
  projectId?: string | null;
  /**
   * "Try uncensored": paint on the Concierge's uncensored understudy instead
   * of `imageProfileId` (which is then only excluded from the lookup). Set by
   * `POST /api/v1/chats/[id]?action=retry-image-uncensored` with
   * `{ kind: 'background' }`. Never changes the chat's state.
   */
  forceUncensored?: boolean;
  /**
   * With `forceUncensored`: image profiles the refused backdrop's trail names
   * (the painter that refused, any understudy tried after it), excluded from
   * the run-time understudy lookup beside `imageProfileId`, so the retry never
   * goes back to the painter that just refused.
   */
  excludeImageProfileIds?: string[];
}

/**
 * Payload for character avatar generation job
 */
export interface CharacterAvatarGenerationPayload {
  /** Chat ID where the outfit changed */
  chatId: string;
  /** Character ID to generate avatar for */
  characterId: string;
  /** Image profile ID to use for generation */
  imageProfileId: string;
  /**
   * One-shot equipped-slots override: when set, the avatar prompt is built
   * from these slots instead of the chat's stored `equippedOutfit`. Used
   * when the user generates from a "fitting room" composition that does
   * not match what the character is actually wearing in the chat.
   */
  equippedSlotsOverride?: EquippedSlots | null;
  /**
   * Reroll: skip the avatar configuration cache and generate unconditionally,
   * rebinding the configuration's cache key to the new image. Set by the manual
   * regenerate button; automatic wardrobe-change triggers leave it unset so a
   * configuration that has already been drawn costs nothing to re-enter.
   */
  force?: boolean;
  /**
   * An automatic refresh held until the chat's next turn: the job is enqueued
   * with status `HELD` and released (moved to `PENDING`) by
   * {@link releaseHeldAvatarRefreshes} when a turn is triggered. Every later
   * wardrobe or Inventory change for the character collapses into the one held
   * job (the handler reads the outfit when it runs; a changed image profile
   * replaces the held payload).
   */
  awaitingTurn?: boolean;
}

/**
 * Payload for a wardrobe item picture queued by a wardrobe tool. Tools only
 * create and edit character-owned items, so the container is always the
 * owning character's wardrobe.
 */
export interface WardrobeItemImageGenerationPayload {
  /** Chat the tool ran in — scopes the pending-job dedupe and the realtime hint, and its Concierge state governs the picture */
  chatId: string;
  /** The character whose wardrobe holds the item (the recipient, for a gift) */
  characterId: string;
  /** The wardrobe item to draw */
  itemId: string;
}

/**
 * Payload for chat danger classification job
 */
export interface ChatDangerClassificationPayload {
  chatId: string;
  connectionProfileId: string;
}

/**
 * Result of enqueueing a chat danger classification job
 */
export interface ChatDangerClassificationEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Payload for conversation render job (Scriptorium). `fullReembed` embeds
 * every interchange chunk, not just the newest (an on-demand re-render).
 * Inferred from its schema.
 */
export type ConversationRenderPayload = z.infer<typeof ConversationRenderPayloadSchema>;

/**
 * Result of enqueueing a conversation render job
 */
export interface ConversationRenderEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Payload for a memory-maintenance job (memory refactor §3.9). One job per
 * character; the phases run in their fixed order.
 */
export interface MemoryMaintenancePayload {
  characterId: string;
  /** Phases asked for; omitted, every phase the settings allow. */
  phases?: MaintenancePhase[];
  /** Why the job was enqueued (for the ledger and logs). */
  reason: MaintenanceReason;
  /**
   * Phases asked for by hand, which run whatever the enabled switches and
   * per-phase toggles say. Set at enqueue: a manual request's phases (all of
   * them when it names none); empty for an automatic request.
   */
  exemptPhases?: MaintenancePhase[];
  /** Per-run overrides (a manual run's cluster threshold, say — bug 223). */
  settings?: MaintenanceRunSettings;
}

/**
 * Payload for the per-chat memory regenerate job.
 *
 * One job per chat. The handler wipes the chat's existing memories
 * (and their vector store entries), then enqueues one MEMORY_EXTRACTION
 * job per user-message turn opener. For greeting-only chats with no user
 * messages, it enqueues a single null-opener extraction.
 */
export interface MemoryRegenerateChatPayload {
  chatId: string;
  /** Connection profile to use for the extraction LLM passes — resolved at enqueue time. */
  connectionProfileId: string;
}

/**
 * Payload for the regenerate-all fan-out job.
 *
 * The HTTP handler returns immediately after enqueuing one of these. The
 * background processor then enumerates the user's chats, walks the memory
 * table for orphan chatIds, and enqueues one MEMORY_REGENERATE_CHAT per
 * chat. Doing the heavy enumeration here keeps the API response sub-second
 * even on instances with tens of thousands of memories.
 */
export interface MemoryRegenerateAllPayload {
  /** Standard cheap-LLM profile to use for non-dangerous chats. */
  standardProfileId: string;
  /** Profile to use for chats marked `isDangerousChat`; same as standardProfileId when no dangerous-compatible cheap LLM is configured. */
  dangerousProfileId: string;
}

/**
 * Payload for scene state tracking job
 */
export interface SceneStateTrackingPayload {
  chatId: string;
  characterIds: string[];
  connectionProfileId: string;
}

/**
 * Payload for an autonomous-room turn (4.6 Private Character Rooms).
 *
 * `runId` is matched against `chats.currentRunId` by the handler's stale-run
 * guard: a queued turn whose runId no longer matches a newer authoritative
 * run exits cleanly without enqueueing a successor.
 */
export interface AutonomousRoomTurnPayload {
  chatId: string;
  runId: string;
}

/**
 * Result of enqueueing a scene state tracking job
 */
export interface SceneStateTrackingEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/** Whether two id lists of queued payloads name the same ids, in any order. */
function sameIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = new Set(a ?? []);
  const right = new Set(b ?? []);
  return left.size === right.size && [...left].every(id => right.has(id));
}

/**
 * Enqueue a chat danger classification job. The classifier reads the chat
 * when it runs, so a queued job absorbs the request and a running one does
 * not. The connection profile it reads from the payload: the latest one wins.
 */
export async function enqueueChatDangerClassification(
  payload: ChatDangerClassificationPayload,
  options?: EnqueueJobOptions
): Promise<ChatDangerClassificationEnqueueResult> {
  return enqueueDeduped('CHAT_DANGER_CLASSIFICATION', payload, {
    key: p => p.chatId,
    absorbs: 'pending',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId,
    label: 'ChatDangerClassification',
  }, options);
}

/**
 * Enqueue a scene state tracking job. The tracker reads the chat when it
 * runs, so a queued job absorbs the request and a running one does not. The
 * cast and the connection profile it reads from the payload: the latest win.
 */
export async function enqueueSceneStateTracking(
  payload: SceneStateTrackingPayload,
  options?: EnqueueJobOptions
): Promise<SceneStateTrackingEnqueueResult> {
  return enqueueDeduped('SCENE_STATE_TRACKING', payload, {
    key: p => p.chatId,
    absorbs: 'pending',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId
      || !sameIds(incoming.characterIds, waiting.characterIds),
    label: 'SceneStateTracking',
  }, options);
}

/**
 * Payload for a history sweep: read what is new in one history's source chats
 * and file an entry by its rubric (docs/developer/features/complete/scene-closing-and-history.md).
 */
export interface HistorySweepPayload {
  historyId: string;
  /** Sweep now: read chats active in the last two hours too. */
  ignoreWait?: boolean;
  /** 0 for a sweep the tick or the operator started; n for its nth continuation. */
  continuation?: number;
}

/**
 * Enqueue a history sweep. One sweep per history at a time: the tick and
 * **Sweep now** ask {@link isHistorySweepInFlight} first, and a queued or
 * running job of the same history and continuation absorbs the request. A
 * continuation carries its number in the key, so the running job that queues
 * it does not absorb it. A request that ignores the wait makes a waiting sweep
 * one that does, never the reverse.
 */
export async function enqueueHistorySweep(
  payload: HistorySweepPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  return enqueueDeduped('HISTORY_SWEEP', payload, {
    key: p => `${p.historyId}#${p.continuation ?? 0}`,
    absorbs: 'active',
    replaces: (incoming, waiting) => incoming.ignoreWait === true && waiting.ignoreWait !== true,
    label: 'HistorySweep',
  }, options);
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

/**
 * Enqueue a conversation render job (Scriptorium). The renderer reads the
 * chat when it runs, so a queued job absorbs the request and a running one
 * does not. A request to embed every chunk (`fullReembed`) makes a waiting
 * plain render a full one; a plain request never makes a full one plain.
 */
export async function enqueueConversationRender(
  payload: ConversationRenderPayload,
  options?: EnqueueJobOptions
): Promise<ConversationRenderEnqueueResult> {
  return enqueueDeduped('CONVERSATION_RENDER', payload, {
    key: p => p.chatId,
    absorbs: 'pending',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.fullReembed === true && waiting.fullReembed !== true,
    label: 'ConversationRender',
  }, options);
}

/**
 * Which jobs may absorb an enqueue — the one rule every deduped enqueue
 * states (refactor 4.13 §5.3).
 *
 * - `'pending'`: only a job not yet claimed. A handler that reads its inputs
 *   when it runs is covered by any queued job, but a job already PROCESSING
 *   has "missed the bus": it read them before this change, so the request
 *   needs a fresh job.
 * - `'active'`: a PROCESSING job absorbs it too. Only where a running job
 *   provably covers a later request (the request names something immutable,
 *   or a second run would repeat the first's work).
 * - `'held'`: only a job HELD for its chat's next turn absorbs it. For an
 *   enqueue that is itself held (`options.held`), so a held request collapses
 *   into the held job and never into one already queued to run.
 */
export type DedupeAbsorbs = 'pending' | 'active' | 'held';

/** The statuses whose jobs may absorb an enqueue under each rule. */
const ABSORBING_STATUSES: Record<DedupeAbsorbs, BackgroundJobStatus[]> = {
  pending: ['PENDING'],
  active: ['PENDING', 'PROCESSING'],
  held: ['HELD'],
};

export interface DedupeRule<P> {
  /** What makes two jobs "the same", computed on the queued payloads as well. */
  key: (payload: P) => string;
  /** Required, no default: see {@link DedupeAbsorbs}. */
  absorbs: DedupeAbsorbs;
  /**
   * Narrow the queue read to jobs whose payload carries the same value in
   * this field, so a busy type is not read whole on every enqueue. The key
   * must imply it.
   */
  scope?: 'chatId' | 'entityId' | 'characterId';
  /**
   * For a payload that carries more than its key says and that the handler
   * reads from the payload rather than from live state: whether the incoming
   * payload takes the place of the waiting job's (the latest request wins).
   * Every such field needs it, or a merged request silently loses that part.
   * Asked of a job that has not started only: under `'active'`, a running
   * absorber has read its payload and is left as it is. A rule without it
   * leaves the waiting payload as it is.
   */
  replaces?: (incoming: P, waiting: P) => boolean;
  /**
   * With `replaces`: the payload the waiting job is given, when it must keep
   * something of its own. The incoming payload as it is when absent.
   */
  replacement?: (incoming: P, waiting: P) => P;
  /** Log prefix. */
  label: string;
}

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
  label: string,
): Promise<boolean> {
  if (waiting.status !== 'PENDING' && waiting.status !== 'HELD') return false;
  const context = { context: 'background-jobs.queue', type: waiting.type, existingJobId: waiting.id };
  try {
    const replaced = await getRepositories().backgroundJobs.updateQueuedPayload(waiting.id, waiting.status, payload);
    if (replaced === false) {
      logger.debug(`[${label}] The waiting job is no longer waiting; its payload was kept`, context);
      return false;
    }
    logger.debug(`[${label}] Replaced the waiting job's payload with the newer request`, context);
    publishRealtime('jobs');
    return true;
  } catch (error) {
    logger.warn(`[${label}] Failed to replace a waiting job's payload; it keeps its own`, {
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
async function stillStandsForRequest(absorber: BackgroundJob, label: string): Promise<boolean> {
  const status = (await getRepositories().backgroundJobs.findById(absorber.id))?.status;
  logger.debug(`[${label}] Asked whether the job still stands for the newer request`, {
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
  label: string,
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
      logger.debug(`[${label}] The waiting job was claimed or already ranks as high; lane kept`, context);
      return;
    }
    logger.debug(`[${label}] Raised the waiting job to the newer request's lane`, context);
    publishRealtime('jobs');
  } catch (error) {
    logger.warn(`[${label}] Failed to raise a waiting job's lane; it keeps its own`, {
      ...context,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Enqueue a job unless one that absorbs it is already queued, by the rule's
 * key and absorption rule. One that waits is preferred to one that runs. A rule
 * with `replaces` may hand the waiting job the new payload; when that job can no
 * longer take it, a new job is queued, unless the rule is `'active'` and the job
 * was claimed meanwhile: running, it still stands for the request.
 * A waiting job in a lower lane than the request would have had is raised to
 * that lane ({@link raiseWaitingLane}).
 * `options.skipDedupCheck` skips the read (for a caller that owns its own
 * in-flight set). A failed read enqueues anyway: a duplicate job is wasteful,
 * a lost one is not recoverable.
 */
export async function enqueueDeduped<P extends object>(
  type: BackgroundJobType,
  payload: P,
  rule: DedupeRule<P>,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  if (!options?.skipDedupCheck) {
    try {
      const statuses = ABSORBING_STATUSES[rule.absorbs];
      const scopeValue = rule.scope ? (payload as Record<string, unknown>)[rule.scope] : undefined;
      const candidates = await getRepositories().backgroundJobs.findAbsorbers(type, statuses, {
        ...(rule.scope && typeof scopeValue === 'string' ? { payloadField: rule.scope, payloadValue: scopeValue } : {}),
      });
      const wanted = rule.key(payload);
      const matches = candidates.filter(job => rule.key(job.payload as unknown as P) === wanted);
      const existing = matches.find(job => job.status !== 'PROCESSING') ?? matches[0];
      const superseded = !!existing
        && existing.status !== 'PROCESSING'
        && !options?.keepWaitingPayload
        && rule.replaces?.(payload, existing.payload as unknown as P) === true;
      const replacement = existing && superseded && rule.replacement
        ? rule.replacement(payload, existing.payload as unknown as P)
        : payload;
      if (
        existing
        && (!superseded
          || await replaceWaitingPayload(existing, replacement as unknown as Record<string, unknown>, rule.label)
          || (rule.absorbs === 'active' && await stillStandsForRequest(existing, rule.label)))
      ) {
        await raiseWaitingLane(existing, payload as unknown as Record<string, unknown>, options, rule.label);
        logger.debug(`[${rule.label}] Reusing a queued job`, {
          context: 'background-jobs.queue',
          type,
          key: wanted,
          absorbs: rule.absorbs,
          existingJobId: existing.id,
          existingStatus: existing.status,
          payloadReplaced: superseded,
        });
        return { jobId: existing.id, isNew: false };
      }
    } catch (error) {
      logger.warn(`[${rule.label}] Failed to check for existing jobs during enqueue`, {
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

/** What makes two memory extraction jobs the same work. */
function memoryExtractionKey(p: MemoryExtractionPayload): string {
  return JSON.stringify([
    p.chatId,
    p.turnOpenerMessageId ?? null,
    p.extractionAnchorMessageId ?? null,
    memoryExtractionPassOf(p),
    p.cursor ?? null,
    p.sceneCloseId ?? null,
    // A ranged episode job and each continuation of it are their own work.
    p.episodeRange ? [p.episodeRange.afterMessageId, p.episodeRange.throughMessageId] : null,
  ]);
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

/**
 * Enqueue a per-turn memory extraction job.
 *
 * Dedupe key: (chatId, turnOpenerMessageId, extractionAnchorMessageId, pass,
 * cursor). The first character to finalize in a multi-character turn creates
 * the job; later characters' finalize calls fall through to dedup. Greeting /
 * continue turns (where turnOpenerMessageId is null and no anchor is set)
 * dedupe on (chatId, null, null) so a single extraction job covers the
 * greeting tail rather than producing one per assistant message. Autonomous
 * chats set extractionAnchorMessageId per speaker so successive triggers
 * don't collapse to the same null/null key.
 *
 * A live turn absorbs `'pending'`: a running job may have read the transcript
 * before the newest line was spoken, so that line needs a follow-up (#956).
 * The follow-up waits for the running job ({@link turnExtractionWaitUntil})
 * and then reads only the lines past the chat's `turn` cursor, or past what the
 * earlier job noted ({@link turnReadThrough}) when a later turn has moved the
 * cursor on, so nothing is counted twice.
 *
 * A reread (an edited line, a swipe re-roll) absorbs `'pending'` too, since a
 * running job may have read the old text (#1009). It takes the place of the
 * waiting job's payload: a whole read covers the lines that job was for. Beside
 * a running job it gets a job of its own, which waits for that one and retires
 * what it wrote. A running reread that queues its own follow-up passes
 * `skipDedupCheck`: in the job child a replacement that misses goes unseen.
 *
 * Everything else absorbs `'active'`: an anchored turn, a backfill, a fold and
 * a scene close cover a fixed stretch, and a second job for the same key would
 * extract it again and count its memories twice (admission is keyed per job
 * attempt, not per turn).
 *
 * Any other request gives a waiting job its connection profile, since the
 * latest one wins, and nothing else: a reread stays a reread, a rebuild a
 * rebuild, and a turn whose opener was deleted keeps the note of where its
 * lines went. A job that queues its own follow-up passes `keepWaitingPayload`:
 * the profile it was made with is no newer than the waiting job's.
 */
export async function enqueueMemoryExtraction(
  payload: MemoryExtractionPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('MEMORY_EXTRACTION', payload, {
    key: memoryExtractionKey,
    absorbs: isOpenEndedTurnExtraction(payload) || payload.reread ? 'pending' : 'active',
    scope: 'chatId',
    replaces: (incoming, waiting) => !!incoming.reread || incoming.connectionProfileId !== waiting.connectionProfileId,
    replacement: (incoming, waiting) => {
      if (!incoming.reread) return { ...waiting, connectionProfileId: incoming.connectionProfileId };
      if (!waiting.reread) return incoming;
      // Two re-rolls of one line name two replaced variants, and a running job
      // may still write memories stamped with either.
      return {
        ...incoming,
        reread: {
          ...incoming.reread,
          messageIds: Array.from(new Set([...waiting.reread.messageIds, ...incoming.reread.messageIds])),
        },
      };
    },
    label: 'MemoryExtraction',
  }, options);
  return jobId;
}

/**
 * Enqueue a Carina memory-extraction job for a single posted reference answer.
 *
 * Dedupe: keyed on the posted carina message id. Each Carina answer is a
 * distinct message, so this only guards against an accidental double-enqueue
 * for the same message (e.g. a retry of `runCarinaQuery`). The message does
 * not change, so a running job covers it (`'active'`). A waiting one takes the
 * latest request's connection profile. Works from both the
 * main process (markup path) and the forked child (the `ask_carina` tool during
 * an autonomous-room turn) — the child buffers the create back to the parent,
 * exactly as the per-turn extractor already does.
 */
export async function enqueueCarinaMemoryExtraction(
  payload: CarinaMemoryExtractionPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('CARINA_MEMORY_EXTRACTION', payload, {
    key: p => p.carinaMessageId,
    absorbs: 'active',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId,
    label: 'CarinaMemoryExtraction',
  }, options);
  return jobId;
}

/**
 * Enqueue the memory job for a machine-delivered established fact. Runs once
 * per post: dedupe is keyed on the posted message id, which does not change,
 * so a running job covers it (`'active'`).
 */
export async function enqueueEstablishedFactMemories(
  payload: EstablishedFactMemoriesPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('ESTABLISHED_FACT_MEMORIES', payload, {
    key: p => p.messageId,
    absorbs: 'active',
    scope: 'chatId',
    label: 'EstablishedFactMemories',
  }, options);
  return jobId;
}

/**
 * Enqueue the memories of one unmasking. Never merged: each request is a change
 * of face of its own, so a second one for the same words is a second
 * observation, and may name other learners.
 */
export async function enqueueDisguiseRevealMemories(
  payload: DisguiseRevealMemoriesPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return enqueueJob('DISGUISE_REVEAL_MEMORIES', { ...payload }, options);
}

/** Union two phase lists; `undefined` (every phase) absorbs anything. */
function unionPhases(a: MaintenancePhase[] | undefined, b: MaintenancePhase[] | undefined): MaintenancePhase[] | undefined {
  if (!a || !b) return undefined;
  return Array.from(new Set([...a, ...b]));
}

/**
 * The phases a request asks for by hand: they run whatever the enabled
 * switches and per-phase toggles say. A manual request exempts what it names
 * (every phase when it names none); an automatic one exempts nothing.
 */
function exemptPhasesOf(payload: MemoryMaintenancePayload): MaintenancePhase[] {
  if (payload.exemptPhases) return payload.exemptPhases;
  if (payload.reason !== 'manual') return [];
  return payload.phases ?? [...MAINTENANCE_PHASES];
}

/** Fold `payload` into a waiting job's payload. Each phase keeps its own exemption. */
function widenPayload(prior: MemoryMaintenancePayload, payload: MemoryMaintenancePayload): MemoryMaintenancePayload {
  const phases = unionPhases(prior.phases, payload.phases);
  const exemptPhases = Array.from(new Set([...exemptPhasesOf(prior), ...exemptPhasesOf(payload)]));
  const widened: MemoryMaintenancePayload = {
    ...prior,
    ...(phases ? { phases } : {}),
    // For the ledger and the logs only: what may skip the switches is `exemptPhases`.
    reason: payload.reason === 'manual' ? 'manual' : prior.reason,
    exemptPhases,
    ...(payload.settings ? { settings: { ...prior.settings, ...payload.settings } } : {}),
  };
  if (!phases) delete widened.phases;
  return widened;
}

/**
 * Enqueue memory maintenance for one character.
 *
 * Dedupe key is the character, whatever the reason (bug 221): a PENDING
 * maintenance job for the same character absorbs the request — it widens to
 * the phases asked for and adopts the requested overrides — so the daily
 * sweep, a watermark run and a manual run collapse into one job. Each phase
 * keeps its own exemption (`exemptPhases`): a manual request's phases run
 * whatever the switches say, an automatic request's never do, so merging
 * the two never lends a scheduled phase the manual exemption.
 *
 * A PROCESSING job never absorbs a request: it has already read the corpus
 * and may be past the phase asked for. A new PENDING job is created instead,
 * and the handler defers it while the running one finishes, so two runs
 * never work on one character at once. A waiting job claimed between the read
 * and the widening is left as it was, and the request gets its own job too.
 *
 * Retry-hostile: a rerun redoes every model call, and the next scheduled or
 * watermark pass picks up whatever this one left, so attempts default to 1.
 */
export async function enqueueMemoryMaintenance(
  payload: MemoryMaintenancePayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const normalized: MemoryMaintenancePayload = { ...payload, exemptPhases: exemptPhasesOf(payload) };
  const { jobId, isNew } = await enqueueDeduped('MEMORY_MAINTENANCE', normalized, {
    key: p => p.characterId,
    absorbs: 'pending',
    scope: 'characterId',
    replaces: () => true,
    replacement: (incoming, waiting) => widenPayload(waiting, incoming),
    label: 'Maintenance',
  }, { ...options, maxAttempts: options?.maxAttempts ?? 1 });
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

/** Characters queued between two turns of the event loop. */
const MAINTENANCE_ENQUEUES_PER_TURN = 50;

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
  const ids = new Set<string>();
  for (const [i, characterId] of characterIds.entries()) {
    if (i > 0 && i % MAINTENANCE_ENQUEUES_PER_TURN === 0) await yieldToEventLoop();
    ids.add(await enqueueMemoryMaintenance({ ...payload, characterId }, options));
  }
  return [...ids];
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
 * Payload for CHARACTER_HEADSHOULDERS_BACKFILL — generate a head-and-shoulders
 * portrait prompt for one character that lacks one.
 */
export interface CharacterHeadShouldersBackfillPayload {
  characterId: string;
}

/**
 * Enqueue a head-and-shoulders backfill job for a character.
 *
 * Dedupes on the character against PENDING and PROCESSING jobs (`'active'`):
 * the job fills a prompt the character lacks, and a second run would only
 * find it filled. Generation is idempotent, so
 * retries are harmless — callers may raise `maxAttempts` so a cold job child
 * (provider not yet ready) retries instead of giving up.
 */
export async function enqueueCharacterHeadShouldersBackfill(
  payload: CharacterHeadShouldersBackfillPayload,
  options?: EnqueueJobOptions,
): Promise<DedupedEnqueueResult> {
  return enqueueDeduped('CHARACTER_HEADSHOULDERS_BACKFILL', payload, {
    key: p => p.characterId,
    absorbs: 'active',
    label: 'HeadShouldersBackfill',
  }, options);
}

/**
 * Enqueue a per-chat memory regeneration job.
 *
 * Dedupes on the chat against PENDING and PROCESSING jobs (`'active'`): a
 * running regeneration is already wiping and re-queuing that chat, and a
 * second would wipe what the first just re-extracted. A waiting one takes the
 * latest request's connection profile. The regenerate-all job passes
 * `keepWaitingPayload`: one that waits was asked for after its sweep began.
 *
 * Capped at maxAttempts: 1 — a retry would double-enqueue the per-turn
 * extraction jobs spawned by the first attempt.
 */
export async function enqueueMemoryRegenerateChat(
  payload: MemoryRegenerateChatPayload,
  options?: EnqueueJobOptions,
): Promise<string> {
  const { jobId } = await enqueueDeduped('MEMORY_REGENERATE_CHAT', payload, {
    key: p => p.chatId,
    absorbs: 'active',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId,
    label: 'MemoryRegenerateChat',
  }, { ...options, maxAttempts: options?.maxAttempts ?? 1 });
  return jobId;
}

/**
 * Enqueue the regenerate-all fan-out job.
 *
 * The HTTP handler returns immediately after this; the actual chat
 * enumeration and per-chat enqueues happen inside the background job.
 *
 * One fan-out per user at a time (`'active'`): a running fan-out is already
 * enqueuing every chat. Capped at maxAttempts: 1 — a retry would re-enqueue
 * every per-chat wipe.
 *
 * It needs no rule for the profiles in the payload: the one caller,
 * `startRegenerateAll`, deletes an unfinished fan-out before it enqueues, so
 * only a second press of the same moment is ever absorbed.
 */
export async function enqueueMemoryRegenerateAll(
  payload: MemoryRegenerateAllPayload,
  options?: EnqueueJobOptions,
): Promise<DedupedEnqueueResult> {
  return enqueueDeduped('MEMORY_REGENERATE_ALL', payload, {
    key: () => 'all',
    absorbs: 'active',
    label: 'MemoryRegenerateAll',
  }, { ...options, maxAttempts: options?.maxAttempts ?? 1 });
}

/**
 * Enqueue the conversation-summary regeneration job.
 *
 * Re-mirrors every summarized chat's context summary into its participant
 * character vaults (a backfill for the files the Commonplace Book's
 * relevant-conversations retrieval depends on, and a repair after format
 * changes). The HTTP handler returns immediately; the enumeration + per-chat
 * vault writes happen inside the background job.
 *
 * One regeneration per user at a time (`'active'`): a running one is already
 * walking every chat. Capped at maxAttempts: 1 — the work is idempotent, but
 * a retry would re-walk every chat.
 */
export async function enqueueRegenerateConversationSummaries(
  options?: EnqueueJobOptions,
): Promise<DedupedEnqueueResult> {
  return enqueueDeduped('REGENERATE_CONVERSATION_SUMMARIES', {}, {
    key: () => 'all',
    absorbs: 'active',
    label: 'RegenerateConversationSummaries',
  }, { ...options, maxAttempts: options?.maxAttempts ?? 1 });
}

/**
 * Enqueue a context summary job.
 *
 * Dedupe: keyed on the chat and on whether the summary is regenerated whole,
 * so a full rebuild is never absorbed by an ordinary fold. The handler reads
 * the chat when it runs, so a queued job absorbs the request and a running
 * one does not (`'pending'`): "Rebuild summary" clears the summary before it
 * enqueues, and a running job read the chat before that. The connection
 * profile it reads from the payload: the latest one wins.
 */
export async function enqueueContextSummary(
  payload: ContextSummaryPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('CONTEXT_SUMMARY', payload, {
    key: p => `${p.chatId}|${p.forceRegenerate === true ? 'whole' : 'fold'}`,
    absorbs: 'pending',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId,
    label: 'ContextSummary',
  }, options);
  return jobId;
}

/**
 * Enqueue a title update job.
 *
 * Dedupe: keyed on the chat against PENDING and PROCESSING jobs
 * (`'active'`). Multiple finalizer firings at the same interchange checkpoint
 * (multi-character turns, autonomous rooms re-firing every assistant turn)
 * are one request: the running job checks that checkpoint and advances the
 * chat's title cursor past it, and the next checkpoint fires again. A waiting
 * job takes the latest request's connection profile and the higher of the two
 * interchanges, which is where it leaves the cursor.
 */
export async function enqueueTitleUpdate(
  payload: TitleUpdatePayload,
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('TITLE_UPDATE', payload, {
    key: p => p.chatId,
    absorbs: 'active',
    scope: 'chatId',
    replaces: (incoming, waiting) => incoming.connectionProfileId !== waiting.connectionProfileId
      || incoming.currentInterchange > waiting.currentInterchange,
    replacement: (incoming, waiting) => ({
      ...incoming,
      currentInterchange: Math.max(incoming.currentInterchange, waiting.currentInterchange),
    }),
    label: 'Title Update',
  }, options);
  return jobId;
}

/**
 * Enqueue an LLM log cleanup job
 */
export async function enqueueLLMLogCleanup(
  payload: LLMLogCleanupPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return enqueueJob('LLM_LOG_CLEANUP', payload as unknown as Record<string, unknown>, options);
}

/**
 * Enqueue an autonomous-room turn job (4.6 Private Character Rooms).
 *
 * Each turn re-enqueues itself if the run is still alive. The handler's
 * stale-run guard uses `payload.runId` against `chats.currentRunId` to drop
 * jobs left behind by superseded runs. No dedup here — multiple in-flight
 * turn jobs for the same chat is exactly the failure mode the guard catches.
 *
 * `maxAttempts: 1` because the per-room procedure already classifies fatal
 * vs non-fatal errors and decides whether to re-enqueue itself; the job
 * processor's automatic retry would muddle that lifecycle.
 */
export async function enqueueAutonomousRoomTurn(
  payload: AutonomousRoomTurnPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return enqueueJob(
    'AUTONOMOUS_ROOM_TURN',
    payload as unknown as Record<string, unknown>,
    { ...options, maxAttempts: options?.maxAttempts ?? 1 },
  );
}

/**
 * Enqueue the autonomous-room scheduler tick (4.6 Private Character Rooms).
 *
 * Called once per minute by the parent-process timer in
 * `lib/background-jobs/scheduled-autonomous-rooms.ts`. A queued tick absorbs
 * the next one instead of stacking duplicate scans; a running tick has
 * already read the schedule, so it does not (`'pending'`).
 */
export async function enqueueAutonomousRoomScheduleTick(
  options?: EnqueueJobOptions
): Promise<string> {
  const { jobId } = await enqueueDeduped('AUTONOMOUS_ROOM_SCHEDULE_TICK', {}, {
    key: () => 'tick',
    absorbs: 'pending',
    label: 'AutonomousRoomScheduleTick',
  }, { ...options, maxAttempts: options?.maxAttempts ?? 1 });
  return jobId;
}

/**
 * Result of enqueueing an embedding generate job
 */
export interface EmbeddingGenerateEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * Which jobs absorb a request to embed an entity, by the entity's type. Both
 * embedding enqueues follow it, and the record is total, so a new entity type
 * has to state its rule.
 *
 * - `'pending'` where the entity's text is rewritten in place (a memory, a
 *   conversation chunk, a help doc): a running job may have read the text
 *   before the change that prompted the request. Its write is conditional on
 *   that text still being current, so the two cannot leave a stale vector
 *   behind.
 * - `'active'` for a document-store chunk, whose text is fixed for the life
 *   of its id: an indexer replaces a link's chunks with new rows
 *   (`docMountChunks.replaceForLink`) and nothing rewrites one in place
 *   (`mount-chunk-text-chokepoint.test.ts`). A running job for the id is
 *   embedding the very text the request names, so a second job would only
 *   call the provider again for the same vector. Every pass over a store
 *   asks for every chunk still without a vector, and a job is claimed within
 *   a millisecond of being queued, so with `'pending'` two writes to one
 *   store a few milliseconds apart embedded each new chunk twice.
 *
 * A job embeds with the profile in its own payload. That is no reason to
 * queue a second one: a change of provider, model or default profile is
 * followed by a full reindex, which removes every embedding job, and a
 * reindex (the start-up width reconcile's included) inserts its jobs without
 * this rule.
 */
const EMBEDDING_GENERATE_ABSORBS: Record<EmbeddingGeneratePayload['entityType'], DedupeAbsorbs> = {
  MEMORY: 'pending',
  CONVERSATION_CHUNK: 'pending',
  HELP_DOC: 'pending',
  MOUNT_CHUNK: 'active',
};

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
  const result = await enqueueDeduped('EMBEDDING_GENERATE', payload, {
    key: p => p.entityId,
    absorbs: held ? 'held' : EMBEDDING_GENERATE_ABSORBS[payload.entityType],
    scope: 'entityId',
    label: 'EmbeddingGenerate',
  }, held ? { ...options, held: true } : options);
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
 * embedding jobs in the queue, one batch insert. An entity whose job already
 * stands for the request is skipped, by the rule `enqueueEmbeddingGenerate`
 * applies one at a time ({@link EMBEDDING_GENERATE_ABSORBS}); an entity whose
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
    inQueue = await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', statuses);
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

/**
 * Enqueue an embedding refit job (TF-IDF vocabulary rebuild)
 */
export async function enqueueEmbeddingRefit(
  payload: EmbeddingRefitPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return enqueueJob('EMBEDDING_REFIT', payload as unknown as Record<string, unknown>, options);
}

/**
 * Enqueue an embedding reindex all job
 */
export async function enqueueEmbeddingReindexAll(
  payload: EmbeddingReindexAllPayload,
  options?: EnqueueJobOptions
): Promise<string> {
  return enqueueJob('EMBEDDING_REINDEX_ALL', payload as unknown as Record<string, unknown>, options);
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
  return enqueueJob('EMBEDDING_REAPPLY_PROFILE', payload as unknown as Record<string, unknown>, options);
}

/**
 * Result of enqueueing a story background job
 */
export interface StoryBackgroundEnqueueResult {
  jobId: string;
  isNew: boolean;
}

/**
 * The dedupe key of a story background job: the chat, and whether it is a
 * "Try uncensored" job. A forced request must never be absorbed by an ordinary
 * pending job for the chat, which would keep its own payload and paint on the
 * moderated painter again (#681); a forced job absorbs only a forced one.
 */
export function storyBackgroundDedupeKey(
  payload: Pick<StoryBackgroundGenerationPayload, 'chatId' | 'forceUncensored'>
): string {
  return `${payload.chatId}:${payload.forceUncensored ? 'uncensored' : 'plain'}`;
}

/**
 * The painters a waiting "Try uncensored" job and a second press exclude
 * between them. Such a job also excludes its own image profile, so the waiting
 * one's joins the list when the second press names another (L363). An ordinary
 * job excludes only its own.
 */
function excludedPainters(
  incoming: StoryBackgroundGenerationPayload,
  waiting: StoryBackgroundGenerationPayload,
): string[] {
  const replacedPainter = incoming.forceUncensored && waiting.imageProfileId !== incoming.imageProfileId
    ? [waiting.imageProfileId]
    : [];
  return Array.from(new Set([
    ...(waiting.excludeImageProfileIds ?? []),
    ...replacedPainter,
    ...(incoming.excludeImageProfileIds ?? []),
  ]));
}

/**
 * Whether a backdrop request takes the place of a waiting one: it names
 * another image profile, cast, scene or project, or a painter to exclude that
 * the waiting one does not.
 */
function backdropRequestReplaces(
  incoming: StoryBackgroundGenerationPayload,
  waiting: StoryBackgroundGenerationPayload,
): boolean {
  return incoming.imageProfileId !== waiting.imageProfileId
    || !sameIds(incoming.characterIds, waiting.characterIds)
    || (incoming.sceneContext ?? '') !== (waiting.sceneContext ?? '')
    || (incoming.projectId ?? null) !== (waiting.projectId ?? null)
    || !sameIds(excludedPainters(incoming, waiting), waiting.excludeImageProfileIds);
}

/**
 * Enqueue a story background generation job. The handler reads the chat
 * when it runs, so a queued job of the same kind (ordinary or "Try
 * uncensored") absorbs the request and a running one does not. The image
 * profile, the cast, the scene and the project it reads from the payload, so
 * a request that differs in one of them replaces the waiting job's payload:
 * the latest wins, and one picture is made. Painters to exclude add up.
 */
export async function enqueueStoryBackgroundGeneration(
  payload: StoryBackgroundGenerationPayload,
  options?: EnqueueJobOptions
): Promise<StoryBackgroundEnqueueResult> {
  logger.debug('[StoryBackground] Enqueue requested', {
    context: 'background-jobs.queue',
    chatId: payload.chatId,
    dedupeKey: storyBackgroundDedupeKey(payload),
  });
  return enqueueDeduped('STORY_BACKGROUND_GENERATION', payload, {
    key: storyBackgroundDedupeKey,
    absorbs: 'pending',
    scope: 'chatId',
    replaces: backdropRequestReplaces,
    replacement: (incoming, waiting) => {
      const excludeImageProfileIds = excludedPainters(incoming, waiting);
      return { ...incoming, ...(excludeImageProfileIds.length > 0 ? { excludeImageProfileIds } : {}) };
    },
    label: 'StoryBackground',
  }, options);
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

/** A fitting-room outfit as a comparable string; null for "what the character wears". */
function outfitOverrideKey(slots: EquippedSlots | null | undefined): string | null {
  if (!slots) return null;
  return JSON.stringify(Object.entries(slots).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Whether an avatar request takes the place of a waiting one: it asks for
 * another image profile, another fitting-room outfit or a reroll. An
 * automatic request never overwrites a waiting reroll the operator asked for.
 */
function avatarRequestReplaces(
  incoming: CharacterAvatarGenerationPayload,
  waiting: CharacterAvatarGenerationPayload,
): boolean {
  if (waiting.force === true && incoming.force !== true) return false;
  return incoming.imageProfileId !== waiting.imageProfileId
    || (incoming.force === true) !== (waiting.force === true)
    || outfitOverrideKey(incoming.equippedSlotsOverride) !== outfitOverrideKey(waiting.equippedSlotsOverride);
}

/**
 * Enqueue a character avatar generation job.
 *
 * Collapses onto a still-PENDING avatar job for this chat+character
 * (`'pending'`). The handler reads the worn outfit and the carried objects
 * when it runs, so one queued job covers any later change to those. The image
 * profile, the fitting-room outfit and `force` it reads from the payload, so a
 * request that differs in one of them replaces the waiting job's payload
 * (#901): the latest request wins, and one portrait is drawn. A PROCESSING job
 * has already built its prompt, so a change made after that point needs a
 * fresh job.
 *
 * An automatic refresh (`awaitingTurn`) is written HELD until the chat's next
 * turn and collapses only onto another HELD job (`'held'`); a manual
 * regenerate is never absorbed by a held job, which would park the button's
 * request, and a held request is never absorbed by a PENDING one.
 */
export async function enqueueCharacterAvatarGeneration(
  payload: CharacterAvatarGenerationPayload,
  options?: EnqueueJobOptions
): Promise<DedupedEnqueueResult> {
  const held = payload.awaitingTurn === true;
  const result = await enqueueDeduped('CHARACTER_AVATAR_GENERATION', payload, {
    // A released held job is PENDING with `awaitingTurn` still set; the key
    // keeps a manual regenerate from collapsing into it.
    key: p => `${p.characterId}:${p.awaitingTurn === true ? 'held' : 'now'}`,
    absorbs: held ? 'held' : 'pending',
    scope: 'chatId',
    replaces: avatarRequestReplaces,
    label: 'CharacterAvatar',
  }, held ? { ...options, held: true } : options);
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

/**
 * The chat is going away: cancel the avatar refreshes held for a turn that
 * will never come. Returns how many were cancelled. Never throws.
 */
export async function cancelHeldAvatarRefreshes(chatId: string): Promise<number> {
  try {
    const held = await findHeldAvatarRefreshes(chatId);
    let cancelled = 0;
    for (const job of held) {
      if (await getRepositories().backgroundJobs.cancel(job.id)) cancelled++;
    }
    if (cancelled > 0) {
      logger.info('[CharacterAvatar] Cancelled held avatar refreshes for a deleted chat', {
        context: 'background-jobs.queue',
        chatId,
        cancelled,
      });
      publishRealtime('jobs');
    }
    return cancelled;
  } catch (error) {
    logger.warn('[CharacterAvatar] Failed to cancel held avatar refreshes', {
      context: 'background-jobs.queue',
      chatId,
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/**
 * Enqueue a picture of one wardrobe item, on behalf of a wardrobe tool.
 * Collapses against a still-PENDING job for the same item (`'pending'`): the
 * handler reads the item when it runs, so one queued job already covers any
 * later edit. A PROCESSING job has already built its prompt, so a fresh one
 * is enqueued.
 */
export async function enqueueWardrobeItemImageGeneration(
  payload: WardrobeItemImageGenerationPayload,
): Promise<DedupedEnqueueResult> {
  // One try: a refusal or a provider failure would only be paid for again.
  const result = await enqueueDeduped('WARDROBE_ITEM_IMAGE_GENERATION', payload, {
    key: p => p.itemId,
    absorbs: 'pending',
    scope: 'chatId',
    label: 'WardrobeItemImage',
  }, { maxAttempts: 1 });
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
 * Payload for wardrobe outfit announcement job
 */
export interface WardrobeOutfitAnnouncementPayload {
  /** Chat where the outfit change occurred */
  chatId: string;
  /** Character whose outfit changed */
  characterId: string;
}

/**
 * Enqueue a wardrobe outfit announcement job, fire-and-forget.
 *
 * Originally this scheduled the announcement an entire minute out so a flurry
 * of small slot edits could collapse into a single Aurora message. With the
 * Wardrobe dialog's "Wear this" gesture committing whole compositions in one
 * shot, the operator expects the announcement (and avatar regen) to land
 * promptly.
 *
 * Collapses only against a still-PENDING job for the same (chat, character)
 * (`'pending'`). A job already claimed has snapshotted the equipped state and
 * can't absorb fresh changes; letting it would strand post-claim slot edits
 * with no follow-up announcement.
 */
export async function enqueueWardrobeOutfitAnnouncement(
  payload: WardrobeOutfitAnnouncementPayload,
): Promise<DedupedEnqueueResult> {
  const scheduledAt = new Date();
  const result = await enqueueDeduped('WARDROBE_OUTFIT_ANNOUNCEMENT', payload, {
    key: p => p.characterId,
    absorbs: 'pending',
    scope: 'chatId',
    label: 'WardrobeAnnouncement',
  }, { scheduledAt });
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
