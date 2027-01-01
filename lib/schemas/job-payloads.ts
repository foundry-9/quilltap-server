/**
 * What each background job type is asked with: one payload schema per type, and
 * the types inferred from them.
 *
 * How a type behaves in the queue (where it runs, its lane, what a second
 * request does to a waiting one) is its definition, in
 * `lib/background-jobs/definitions/`. The payloads are here, below it, so that
 * code of any layer can name them.
 *
 * A schema describes the rows in the queue, which an older build may have
 * written. So a key it does not know is no error, and a field that is gone stays
 * listed as deprecated while a row can still carry it. An id is any text, since
 * the handler looks it up, but for the payloads an operator can send and an
 * outfit, whose schemas are defined elsewhere. No field of a payload has a
 * default: "not given" means something to a merge.
 *
 * @module schemas/job-payloads
 */

import { z } from 'zod';
import {
  ConversationRenderPayloadSchema as OperatorConversationRenderPayloadSchema,
  EmbeddingReapplyProfilePayloadSchema as OperatorEmbeddingReapplyProfilePayloadSchema,
  EmbeddingRefitPayloadSchema as OperatorEmbeddingRefitPayloadSchema,
  EmbeddingReindexAllPayloadSchema as OperatorEmbeddingReindexAllPayloadSchema,
  type BackgroundJobType,
} from './job.types';
import { MAINTENANCE_PHASES, MAINTENANCE_REASONS } from './maintenance-phases';
import { MemoryConsolidationSettingsSchema, type MemoryConsolidationSettings } from './settings.types';
import { EquippedSlotsSchema } from './wardrobe.types';

/** A job that needs nothing but its type. */
const EmptyPayloadSchema = z.object({});

// ============================================================================
// MEMORY
// ============================================================================

/** The grain a MEMORY_EXTRACTION job runs at. */
export const MemoryExtractionPassSchema = z.enum(['turn', 'other-fold', 'episode-fold', 'scene-close']);
export type MemoryExtractionPass = z.infer<typeof MemoryExtractionPassSchema>;

/**
 * Written onto a turn's extraction jobs when the user message that opened it is
 * deleted and some of its lines stay (`noteTurnJoined`, #1130).
 */
export const JoinedTurnSchema = z.object({
  /** The user message that opens the turn those lines are in now; null for the greeting. */
  turnOpenerMessageId: z.string().nullable(),
  /** The characters' lines that stayed. */
  lineIds: z.array(z.string()),
});
export type JoinedTurn = z.infer<typeof JoinedTurnSchema>;

/**
 * Marks a turn extraction asked for by an edited line, a swipe re-roll or a
 * deleted line (#1009). The turn is read whole (or from `fromLinesOn`) and
 * exactly once, so such a request takes the place of a waiting job of the turn,
 * waits for a running one, and retires what that one wrote before it reads
 * (`retireTurnMemoriesBeforeReread`, `lib/services/chat-message/message-edit-impact.ts`).
 */
export const TurnRereadPayloadSchema = z.object({
  /** The rewritten lines: the edited message, the variant a re-roll replaced, or a line that is left and the deleted ones. */
  messageIds: z.array(z.string()),
  /** Why the old memories go, for `retireMemories`. */
  reason: z.enum(['message-edit', 'swipe-regenerate', 'message-cascade']),
  /**
   * Retire and read only from the first of `messageIds` that is still in the
   * chat to the end of its turn: lines that joined the turn when their own
   * opener was deleted, beside memories of the turn that are to stay. With none
   * left nothing is read, and only what is stamped with them is retired.
   */
  fromLinesOn: z.boolean().optional(),
});
export type TurnRereadPayload = z.infer<typeof TurnRereadPayloadSchema>;

/**
 * The stretch a removed scene close covered, to be given its automatic
 * episodes again by a one-off ranged `episode-fold` job
 * (`runRemovedStretchEpisodes`, `lib/scene-close/pass.ts`). The chat's
 * episode cursor is not read or moved; a continuation carries the message it
 * has read through as its new `afterMessageId`.
 */
export const EpisodeRangePayloadSchema = z.object({
  /** The removed close, for the logs. */
  sceneCloseId: z.string(),
  /** Read after this message; null for the start of the chat. */
  afterMessageId: z.string().nullable(),
  /** Read through this message (the removed close's last). */
  throughMessageId: z.string(),
  /** Holders that still keep automatic episodes inside the stretch: none are written for them. */
  skipCharacterIds: z.array(z.string()),
});
export type EpisodeRangePayload = z.infer<typeof EpisodeRangePayloadSchema>;

/**
 * `MEMORY_EXTRACTION`: read a turn, or a fold pass's backlog, for memories.
 *
 * The handler rebuilds the TurnTranscript from chat state at execution time
 * (the chat is the source of truth; a transcript written into the job would
 * only go stale faster than the job drains).
 */
export const MemoryExtractionPayloadSchema = z.object({
  chatId: z.string(),
  /**
   * USER message ID that opened this turn. May be null for greeting-only,
   * continue/nudge turns, and autonomous chats where there's no fresh user
   * input: the handler skips the user-pass and runs only the self /
   * inter-character passes.
   */
  turnOpenerMessageId: z.string().nullable(),
  /**
   * Optional terminal anchor: the ASSISTANT message ID that marks the end
   * of this turn's transcript window. When set, buildTurnTranscript stops
   * after collecting the message whose id matches.
   *
   * Set for autonomous chats, which have no USER openers, so that each
   * speaker's turn is its own job; unset for normal salon chats, where
   * turnOpenerMessageId is unique per turn already. A fold catch-up puts here
   * what tells it from the next one.
   */
  extractionAnchorMessageId: z.string().nullable().optional(),
  /**
   * Lines at or before this message are context, not material (bug 245).
   * Set by a regenerate for an autonomous room (the previous speaker's
   * anchor); a live job leaves it unset and reads the chat's `turn` cursor.
   */
  extractAfterMessageId: z.string().nullable().optional(),
  /**
   * Written by the job on its own row as it completes, never by an enqueue:
   * the messages of the turn it read, in the chat's order
   * (`recordTurnReadThrough`).
   */
  readThroughMessageIds: z.array(z.string()).optional(),
  /**
   * Written by an anchored job on its own row, never by an enqueue, when it
   * leaves its turn to a follow-up (`recordTurnPutOff`).
   */
  putOff: z.boolean().optional(),
  /**
   * Written on the stored rows, never by an enqueue, when the turn's opener is
   * deleted and lines of the turn stay: where they went (`joinedTurnOf`).
   */
  joinedTurn: JoinedTurnSchema.optional(),
  /** @deprecated Rows finished before 5.0.3: only the last line read. */
  readThroughMessageId: z.string().optional(),
  connectionProfileId: z.string(),
  /**
   * The grain (memory refactor §3.7): `'turn'` (the default) runs the turn
   * passes over the turn the opener/anchor locate; `'other-fold'` and
   * `'episode-fold'` are a fold pass's catch-up over the chat's backlog past
   * that pass's cursor (enqueued by the daily maintenance sweep, a regenerate,
   * or a catch-up job that left slices unread).
   */
  pass: MemoryExtractionPassSchema.optional(),
  /**
   * Catch-ups: the cursor position the job was enqueued at. Part of what makes
   * it the same work, so a continuation never collapses into the job that
   * enqueued it. The job always reads the live cursor.
   */
  cursor: z.string().nullable().optional(),
  /** Catch-ups: run even if the chat is not idle (a regenerate or a whole chat read by hand wants it now). */
  ignoreIdle: z.boolean().optional(),
  /** `pass: 'scene-close'`: the close whose confirmed items the pass admits (no model call). */
  sceneCloseId: z.string().nullable().optional(),
  /**
   * `pass: 'episode-fold'` only: write the automatic episodes again for one
   * stretch a removed scene close covered, leaving the chat's episode cursor
   * where it is (it has already read past the stretch).
   */
  episodeRange: EpisodeRangePayloadSchema.nullable().optional(),
  /**
   * A rebuild of history (regenerate, queue-memories, SillyTavern import), not
   * live conversation: the extraction rate limit does not apply to it, and its
   * inserts do not count towards it. Without this a 100-turn regenerate would
   * hit the hourly cap after a handful of turns and lose every later turn.
   */
  backfill: z.boolean().optional(),
  /**
   * Set beside `backfill` when a line of the turn was rewritten and its
   * memories are to be formed again.
   */
  reread: TurnRereadPayloadSchema.optional(),
  /** @deprecated Rows queued before Phase D: `pass: 'other-fold'`. Read by `memoryExtractionPassOf` only. */
  foldOtherCatchup: z.boolean().optional(),
  /** @deprecated Rows queued before Phase D: `ignoreIdle`. */
  foldOtherIgnoreIdle: z.boolean().optional(),
  /** @deprecated Rows queued before Phase D: `pass: 'episode-fold'`. */
  foldEpisodeCatchup: z.boolean().optional(),
});
export type MemoryExtractionPayload = z.infer<typeof MemoryExtractionPayloadSchema>;

/**
 * `CARINA_MEMORY_EXTRACTION`: form memories of one Carina exchange.
 *
 * Unlike the per-turn extractor, a Carina exchange is a single isolated Q&A:
 * the answerer (who may not even be a chat participant) is asked a question and
 * posts a `systemSender: 'carina'` reference answer. That message is excluded
 * from the normal per-turn transcript (every systemSender message is), so its
 * memories are formed through this dedicated path instead. The handler keys on
 * the posted carina message (its `content` is the answer, its
 * `carinaMeta.question` the prompt) and runs a one-slice SELF extraction for
 * the answerer.
 */
export const CarinaMemoryExtractionPayloadSchema = z.object({
  chatId: z.string(),
  /** The posted Carina reference-answer message (systemSender 'carina'). */
  carinaMessageId: z.string(),
  /** The answerer character whose SELF memories this exchange forms. */
  answererId: z.string(),
  /** Connection profile to source the cheap-LLM extractor from. */
  connectionProfileId: z.string(),
});
export type CarinaMemoryExtractionPayload = z.infer<typeof CarinaMemoryExtractionPayloadSchema>;

/**
 * `ESTABLISHED_FACT_MEMORIES`. A machine-delivered established fact (a Host
 * row, `systemKind: 'established-fact'`) has no speaker for LLM extraction to
 * interpret, so the handler admits it verbatim as one MANUAL memory per
 * non-removed LLM seat, absent and silent seats included.
 */
export const EstablishedFactMemoriesPayloadSchema = z.object({
  chatId: z.string(),
  /** The posted Host fact row. Its `content` is the fact. */
  messageId: z.string(),
});
export type EstablishedFactMemoriesPayload = z.infer<typeof EstablishedFactMemoriesPayloadSchema>;

/**
 * `DISGUISE_REVEAL_MEMORIES`: who learned what of an unmasking, and about whom.
 * Each named character admits `text` about the wearer as one MANUAL memory.
 */
export const DisguiseRevealMemoriesPayloadSchema = z.object({
  chatId: z.string(),
  wearerId: z.string(),
  /** The sentence, written once, so that every attempt admits the same words. */
  text: z.string(),
  /** The characters that learned it, each once. */
  learnerIds: z.array(z.string()),
});
export type DisguiseRevealMemoriesPayload = z.infer<typeof DisguiseRevealMemoriesPayloadSchema>;

/**
 * Consolidation knobs of one run: the settings' own fields and bounds, each
 * optional and none with a default. A default would put a value beside the one
 * knob that was asked for and overrule the saved settings.
 */
const ConsolidationOverridesSchema = z.object(
  Object.fromEntries(
    Object.entries(MemoryConsolidationSettingsSchema.shape).map(([name, field]) => [name, field.unwrap().optional()]),
  ),
) as unknown as z.ZodType<Partial<MemoryConsolidationSettings>>;

/** What a single maintenance run may override. */
export const MaintenanceRunSettingsSchema = z.object({
  /** Consolidation knobs for this run (a dry run's tuning; bug 223's threshold). */
  consolidation: ConsolidationOverridesSchema.optional(),
  /** Most clusters consolidated in this run. */
  maxClustersPerRun: z.number().optional(),
  /** The demotable-row cap for this run; otherwise the character's own (override → global). */
  cap: z.number().optional(),
});
export type MaintenanceRunSettings = z.infer<typeof MaintenanceRunSettingsSchema>;

/**
 * `MEMORY_MAINTENANCE` (memory refactor §3.9). One job per character; the
 * phases run in their fixed order.
 */
export const MemoryMaintenancePayloadSchema = z.object({
  characterId: z.string(),
  /** Phases asked for; omitted, every phase the settings allow. */
  phases: z.array(z.enum(MAINTENANCE_PHASES)).optional(),
  /** Why the job was enqueued (for the ledger and logs). */
  reason: z.enum(MAINTENANCE_REASONS),
  /**
   * Phases asked for by hand, which run whatever the enabled switches and
   * per-phase toggles say. Set at enqueue: a manual request's phases (all of
   * them when it names none); empty for an automatic request.
   */
  exemptPhases: z.array(z.enum(MAINTENANCE_PHASES)).optional(),
  /** Per-run overrides (a manual run's cluster threshold, say; bug 223). */
  settings: MaintenanceRunSettingsSchema.optional(),
});
export type MemoryMaintenancePayload = z.infer<typeof MemoryMaintenancePayloadSchema>;

/**
 * `MEMORY_REGENERATE_CHAT`, one job per chat. The handler wipes the chat's
 * existing memories, then enqueues one MEMORY_EXTRACTION job per turn.
 */
export const MemoryRegenerateChatPayloadSchema = z.object({
  chatId: z.string(),
  /** Connection profile to use for the extraction LLM passes, resolved at enqueue time. */
  connectionProfileId: z.string(),
});
export type MemoryRegenerateChatPayload = z.infer<typeof MemoryRegenerateChatPayloadSchema>;

/**
 * `MEMORY_REGENERATE_ALL`, the fan-out.
 *
 * The HTTP handler returns immediately after enqueuing one of these. The
 * job then enumerates the chats, walks the memory table for orphan chatIds,
 * and enqueues one MEMORY_REGENERATE_CHAT per chat, which keeps the API
 * response sub-second even with tens of thousands of memories.
 */
export const MemoryRegenerateAllPayloadSchema = z.object({
  /** Standard cheap-LLM profile to use for non-dangerous chats. */
  standardProfileId: z.string(),
  /** Profile to use for chats marked `isDangerousChat`; same as standardProfileId when no dangerous-compatible cheap LLM is configured. */
  dangerousProfileId: z.string(),
});
export type MemoryRegenerateAllPayload = z.infer<typeof MemoryRegenerateAllPayloadSchema>;

// ============================================================================
// CHATS
// ============================================================================

export const ContextSummaryPayloadSchema = z.object({
  chatId: z.string(),
  connectionProfileId: z.string(),
  /** Rebuild the summary whole, not fold the new lines into it. */
  forceRegenerate: z.boolean().optional(),
});
export type ContextSummaryPayload = z.infer<typeof ContextSummaryPayloadSchema>;

export const TitleUpdatePayloadSchema = z.object({
  chatId: z.string(),
  connectionProfileId: z.string(),
  currentInterchange: z.number(),
});
export type TitleUpdatePayload = z.infer<typeof TitleUpdatePayloadSchema>;

export const ChatDangerClassificationPayloadSchema = z.object({
  chatId: z.string(),
  connectionProfileId: z.string(),
});
export type ChatDangerClassificationPayload = z.infer<typeof ChatDangerClassificationPayloadSchema>;

export const SceneStateTrackingPayloadSchema = z.object({
  chatId: z.string(),
  characterIds: z.array(z.string()),
  connectionProfileId: z.string(),
});
export type SceneStateTrackingPayload = z.infer<typeof SceneStateTrackingPayloadSchema>;

/**
 * `CONVERSATION_RENDER` (Scriptorium). `fullReembed` embeds every interchange
 * chunk, not just the newest (an on-demand re-render).
 */
export const ConversationRenderPayloadSchema = OperatorConversationRenderPayloadSchema.strip();
export type ConversationRenderPayload = z.infer<typeof ConversationRenderPayloadSchema>;

export const WardrobeOutfitAnnouncementPayloadSchema = z.object({
  /** Chat where the outfit change occurred */
  chatId: z.string(),
  /** Character whose outfit changed */
  characterId: z.string(),
});
export type WardrobeOutfitAnnouncementPayload = z.infer<typeof WardrobeOutfitAnnouncementPayloadSchema>;

// ============================================================================
// PICTURES
// ============================================================================

export const StoryBackgroundGenerationPayloadSchema = z.object({
  /** Chat ID to generate background for */
  chatId: z.string(),
  /** Image profile ID to use for generation */
  imageProfileId: z.string(),
  /** Character IDs participating in the chat */
  characterIds: z.array(z.string()),
  /** Optional scene context (e.g., chat title or summary) */
  sceneContext: z.string().optional(),
  /** Optional project ID if the chat belongs to a project */
  projectId: z.string().nullable().optional(),
  /**
   * "Try uncensored": paint on the Concierge's uncensored understudy instead
   * of `imageProfileId` (which is then only excluded from the lookup). Set by
   * `POST /api/v1/chats/[id]?action=retry-image-uncensored` with
   * `{ kind: 'background' }`. Never changes the chat's state.
   */
  forceUncensored: z.boolean().optional(),
  /**
   * With `forceUncensored`: image profiles the refused backdrop's trail names
   * (the painter that refused, any understudy tried after it), excluded from
   * the run-time understudy lookup beside `imageProfileId`, so the retry never
   * goes back to the painter that just refused.
   */
  excludeImageProfileIds: z.array(z.string()).optional(),
});
export type StoryBackgroundGenerationPayload = z.infer<typeof StoryBackgroundGenerationPayloadSchema>;

export const CharacterAvatarGenerationPayloadSchema = z.object({
  /** Chat ID where the outfit changed */
  chatId: z.string(),
  /** Character ID to generate avatar for */
  characterId: z.string(),
  /** Image profile ID to use for generation */
  imageProfileId: z.string(),
  /**
   * One-shot equipped-slots override: when set, the avatar prompt is built
   * from these slots instead of the chat's stored `equippedOutfit`. Used
   * when the user generates from a "fitting room" composition that does
   * not match what the character is actually wearing in the chat.
   */
  equippedSlotsOverride: EquippedSlotsSchema.nullable().optional(),
  /**
   * Reroll: skip the avatar configuration cache and generate unconditionally,
   * rebinding the configuration's cache key to the new image. Set by the manual
   * regenerate button; automatic wardrobe-change triggers leave it unset so a
   * configuration that has already been drawn costs nothing to re-enter.
   */
  force: z.boolean().optional(),
  /**
   * An automatic refresh held until the chat's next turn: the job is enqueued
   * with status `HELD` and released (moved to `PENDING`) by
   * `releaseHeldAvatarRefreshes` when a turn is triggered. Every later
   * wardrobe or Inventory change for the character collapses into the one held
   * job (the handler reads the outfit when it runs; a changed image profile
   * replaces the held payload).
   */
  awaitingTurn: z.boolean().optional(),
});
export type CharacterAvatarGenerationPayload = z.infer<typeof CharacterAvatarGenerationPayloadSchema>;

/**
 * `WARDROBE_ITEM_IMAGE_GENERATION`, queued by a wardrobe tool. Tools only
 * create and edit character-owned items, so the container is always the
 * owning character's wardrobe.
 */
export const WardrobeItemImageGenerationPayloadSchema = z.object({
  /** Chat the tool ran in: scopes the pending-job dedupe and the realtime hint, and its Concierge state governs the picture */
  chatId: z.string(),
  /** The character whose wardrobe holds the item (the recipient, for a gift) */
  characterId: z.string(),
  /** The wardrobe item to draw */
  itemId: z.string(),
});
export type WardrobeItemImageGenerationPayload = z.infer<typeof WardrobeItemImageGenerationPayloadSchema>;

/** `CHARACTER_HEADSHOULDERS_BACKFILL`: a head-and-shoulders portrait prompt for one character that lacks one. */
export const CharacterHeadShouldersBackfillPayloadSchema = z.object({
  characterId: z.string(),
});
export type CharacterHeadShouldersBackfillPayload = z.infer<typeof CharacterHeadShouldersBackfillPayloadSchema>;

// ============================================================================
// EMBEDDING
// ============================================================================

export const EmbeddingGeneratePayloadSchema = z.object({
  /** Type of entity being embedded */
  entityType: z.enum(['MEMORY', 'CONVERSATION_CHUNK', 'HELP_DOC', 'MOUNT_CHUNK']),
  /** ID of the entity (memory ID, conversation chunk ID, or help doc ID) */
  entityId: z.string(),
  /** ID of the character (for memories) */
  characterId: z.string().optional(),
  /** ID of the embedding profile to use */
  profileId: z.string(),
  /** Chat ID (for conversation chunks) */
  chatId: z.string().optional(),
});
export type EmbeddingGeneratePayload = z.infer<typeof EmbeddingGeneratePayloadSchema>;

/** `EMBEDDING_REFIT` (TF-IDF vocabulary rebuild). */
export const EmbeddingRefitPayloadSchema = OperatorEmbeddingRefitPayloadSchema.strip();
export type EmbeddingRefitPayload = z.infer<typeof EmbeddingRefitPayloadSchema>;

/**
 * `EMBEDDING_REINDEX_ALL`. `scope` is `'all'` when it is not given: wipe and
 * re-embed every memory, conversation chunk and help doc (the manual
 * "Re-embed Everything" path after a model swap). `'mismatched-dim'`
 * re-embeds only rows whose stored embedding dim differs from the profile's
 * target dim (`truncateToDimensions ?? dimensions`), to clean up orphans a
 * previous model left without paying for a full reindex; it does not delete
 * vector stores or cancel in-flight jobs.
 */
export const EmbeddingReindexAllPayloadSchema = OperatorEmbeddingReindexAllPayloadSchema.strip();
export type EmbeddingReindexAllPayload = z.infer<typeof EmbeddingReindexAllPayloadSchema>;

/** `EMBEDDING_REAPPLY_PROFILE` (Matryoshka slice + renormalize). */
export const EmbeddingReapplyProfilePayloadSchema = OperatorEmbeddingReapplyProfilePayloadSchema.strip();
export type EmbeddingReapplyProfilePayload = z.infer<typeof EmbeddingReapplyProfilePayloadSchema>;

// ============================================================================
// ROOMS AND HISTORIES
// ============================================================================

/**
 * `AUTONOMOUS_ROOM_TURN` (4.6 Private Character Rooms).
 *
 * `runId` is matched against `chats.currentRunId` by the handler's stale-run
 * guard: a queued turn whose runId no longer matches a newer authoritative
 * run exits cleanly without enqueueing a successor.
 */
export const AutonomousRoomTurnPayloadSchema = z.object({
  chatId: z.string(),
  runId: z.string(),
});
export type AutonomousRoomTurnPayload = z.infer<typeof AutonomousRoomTurnPayloadSchema>;

/**
 * `HISTORY_SWEEP`: read what is new in one history's source chats and file an
 * entry by its rubric (docs/developer/features/complete/scene-closing-and-history.md).
 */
export const HistorySweepPayloadSchema = z.object({
  historyId: z.string(),
  /** Sweep now: read chats active in the last two hours too. */
  ignoreWait: z.boolean().optional(),
  /** 0 for a sweep the tick or the operator started; n for its nth continuation. */
  continuation: z.number().optional(),
});
export type HistorySweepPayload = z.infer<typeof HistorySweepPayloadSchema>;

// ============================================================================
// EVERY TYPE
// ============================================================================

/** The payload schema of every job type. Total: a type without one is a type error. */
export const JOB_PAYLOAD_SCHEMAS = {
  MEMORY_EXTRACTION: MemoryExtractionPayloadSchema,
  CONTEXT_SUMMARY: ContextSummaryPayloadSchema,
  TITLE_UPDATE: TitleUpdatePayloadSchema,
  // The job goes by the settings as they are when it runs. A row queued by a
  // build before 5.1 can carry `llmRetentionDays`, `logRetentionDays` or
  // `retentionDays`, which are ignored.
  LLM_LOG_CLEANUP: EmptyPayloadSchema,
  EMBEDDING_GENERATE: EmbeddingGeneratePayloadSchema,
  EMBEDDING_REFIT: EmbeddingRefitPayloadSchema,
  EMBEDDING_REINDEX_ALL: EmbeddingReindexAllPayloadSchema,
  EMBEDDING_REAPPLY_PROFILE: EmbeddingReapplyProfilePayloadSchema,
  STORY_BACKGROUND_GENERATION: StoryBackgroundGenerationPayloadSchema,
  CHAT_DANGER_CLASSIFICATION: ChatDangerClassificationPayloadSchema,
  SCENE_STATE_TRACKING: SceneStateTrackingPayloadSchema,
  CHARACTER_AVATAR_GENERATION: CharacterAvatarGenerationPayloadSchema,
  WARDROBE_ITEM_IMAGE_GENERATION: WardrobeItemImageGenerationPayloadSchema,
  CONVERSATION_RENDER: ConversationRenderPayloadSchema,
  MEMORY_MAINTENANCE: MemoryMaintenancePayloadSchema,
  MEMORY_REGENERATE_CHAT: MemoryRegenerateChatPayloadSchema,
  MEMORY_REGENERATE_ALL: MemoryRegenerateAllPayloadSchema,
  WARDROBE_OUTFIT_ANNOUNCEMENT: WardrobeOutfitAnnouncementPayloadSchema,
  AUTONOMOUS_ROOM_TURN: AutonomousRoomTurnPayloadSchema,
  AUTONOMOUS_ROOM_SCHEDULE_TICK: EmptyPayloadSchema,
  CARINA_MEMORY_EXTRACTION: CarinaMemoryExtractionPayloadSchema,
  ESTABLISHED_FACT_MEMORIES: EstablishedFactMemoriesPayloadSchema,
  DISGUISE_REVEAL_MEMORIES: DisguiseRevealMemoriesPayloadSchema,
  CHARACTER_HEADSHOULDERS_BACKFILL: CharacterHeadShouldersBackfillPayloadSchema,
  REGENERATE_CONVERSATION_SUMMARIES: EmptyPayloadSchema,
  HISTORY_SWEEP: HistorySweepPayloadSchema,
} as const satisfies Record<BackgroundJobType, z.ZodType<object>>;

/** The payload of every job type, by type. */
export type JobPayloads = { [T in BackgroundJobType]: z.infer<(typeof JOB_PAYLOAD_SCHEMAS)[T]> };

export type LLMLogCleanupPayload = JobPayloads['LLM_LOG_CLEANUP'];
