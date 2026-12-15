/**
 * Job Type Definitions
 *
 * Contains schemas for background jobs used for async processing
 * like memory extraction, context summarization, and title updates.
 *
 * @module schemas/job.types
 */

import { z } from 'zod';
import {
  UUIDSchema,
  TimestampSchema,
} from './common.types';

// ============================================================================
// BACKGROUND JOB ENUMS
// ============================================================================

export const BackgroundJobTypeEnum = z.enum([
  'MEMORY_EXTRACTION',
  'CONTEXT_SUMMARY',
  'TITLE_UPDATE',
  'LLM_LOG_CLEANUP',
  'EMBEDDING_GENERATE',    // Generate embedding for a single entity (memory)
  'EMBEDDING_REFIT',       // Rebuild TF-IDF vocabulary from all memories
  'EMBEDDING_REINDEX_ALL', // Re-embed all memories after vocabulary change
  'EMBEDDING_REAPPLY_PROFILE', // Slice + renormalize all stored vectors to match the active profile (Matryoshka)
  'STORY_BACKGROUND_GENERATION', // Generate story background image for chat/project
  'CHAT_DANGER_CLASSIFICATION', // Classify chat-level danger from context summary
  'SCENE_STATE_TRACKING', // Track scene state (location, character actions, appearance, clothing)
  'CHARACTER_AVATAR_GENERATION', // Generate character avatar based on equipped wardrobe items
  'WARDROBE_ITEM_IMAGE_GENERATION', // Draw a picture of one wardrobe item, queued by a wardrobe tool
  'CONVERSATION_RENDER', // Deterministic Markdown rendering of conversation (Scriptorium)
  'MEMORY_MAINTENANCE', // One character's maintenance: fold near-duplicates → consolidate → demote → retire → mirror
  'MEMORY_REGENERATE_CHAT', // Wipe one chat's auto-extracted memories and re-enqueue extraction per turn
  'MEMORY_REGENERATE_ALL', // Fan-out wrapper: enumerate chats + orphans and enqueue MEMORY_REGENERATE_CHAT jobs
  'WARDROBE_OUTFIT_ANNOUNCEMENT', // Debounced Aurora announcement of outfit changes
  'AUTONOMOUS_ROOM_TURN', // One turn of an autonomous (character-to-character) room run
  'AUTONOMOUS_ROOM_SCHEDULE_TICK', // Singleton scan: find autonomous rooms due to run per their cron + freshness window
  'CARINA_MEMORY_EXTRACTION', // Form SELF memories for a Carina answerer from a single posted reference Q&A
  'ESTABLISHED_FACT_MEMORIES', // Admit one MANUAL memory per non-removed LLM seat for a machine-delivered established fact
  'CHARACTER_HEADSHOULDERS_BACKFILL', // Generate a head-and-shoulders portrait prompt for a character that lacks one
  'REGENERATE_CONVERSATION_SUMMARIES', // Backfill: re-mirror every summarized chat's summary into its participant character vaults
  'HISTORY_SWEEP', // Read what is new in a history's source chats and file a dated entry by its rubric
]);
export type BackgroundJobType = z.infer<typeof BackgroundJobTypeEnum>;

// ============================================================================
// JOB PAYLOADS AN OPERATOR MAY START BY HAND
// ============================================================================
//
// `POST /api/v1/system/jobs` starts only the job types below, each with its
// payload parsed by the schema here. A type is listed when starting it by hand
// is a sweep, a rebuild or a reindex, and its payload is empty or made of ids
// and plain flags the handler looks up again. Every other type is queued only
// by the code that owns it. The payload types for these jobs are inferred
// from these schemas (`lib/background-jobs/queue-service.ts`).

/** `EMBEDDING_REFIT`: rebuild a built-in profile's TF-IDF vocabulary. */
export const EmbeddingRefitPayloadSchema = z
  .object({
    /** The embedding profile; the handler refits only a built-in one. */
    profileId: UUIDSchema,
    /** Queue a full reindex after the refit (the default unless `false`). */
    triggerReindex: z.boolean().optional(),
  })
  .strict();

/** `EMBEDDING_REINDEX_ALL`: re-embed every memory, chunk and help doc for a profile. */
export const EmbeddingReindexAllPayloadSchema = z
  .object({
    /** The embedding profile. */
    profileId: UUIDSchema,
    /**
     * `'all'` (the default) wipes and re-embeds everything; `'mismatched-dim'`
     * re-embeds only rows whose stored width differs from the profile's
     * target (`truncateToDimensions ?? dimensions`), without deleting vector
     * stores or cancelling jobs.
     */
    scope: z.enum(['all', 'mismatched-dim']).optional(),
  })
  .strict();

/** `EMBEDDING_REAPPLY_PROFILE`: slice and renormalize stored vectors to the profile's width. */
export const EmbeddingReapplyProfilePayloadSchema = z
  .object({
    /** The embedding profile whose `truncateToDimensions` and `normalizeL2` are applied. */
    profileId: UUIDSchema,
  })
  .strict();

/** `CONVERSATION_RENDER`: render one chat's transcript into the Scriptorium again. */
export const ConversationRenderPayloadSchema = z
  .object({
    chatId: UUIDSchema,
    /** Embed every interchange chunk, not only the newest. */
    fullReembed: z.boolean().optional(),
  })
  .strict();

/** A job started by hand with no payload. */
const EmptyOperatorPayloadSchema = z.object({}).strict();

/**
 * The job types `POST /api/v1/system/jobs` starts, each with its payload
 * schema. `LLM_LOG_CLEANUP` started here takes no payload, so it prunes by the
 * saved retention settings.
 */
export const OPERATOR_JOB_PAYLOAD_SCHEMAS = {
  LLM_LOG_CLEANUP: EmptyOperatorPayloadSchema,
  EMBEDDING_REFIT: EmbeddingRefitPayloadSchema,
  EMBEDDING_REINDEX_ALL: EmbeddingReindexAllPayloadSchema,
  EMBEDDING_REAPPLY_PROFILE: EmbeddingReapplyProfilePayloadSchema,
  CONVERSATION_RENDER: ConversationRenderPayloadSchema,
  REGENERATE_CONVERSATION_SUMMARIES: EmptyOperatorPayloadSchema,
} as const satisfies Partial<Record<BackgroundJobType, z.ZodType<Record<string, unknown>>>>;

/** A job type an operator may start by hand. */
export type OperatorJobType = keyof typeof OPERATOR_JOB_PAYLOAD_SCHEMAS;

/** The job types an operator may start by hand, in a fixed order. */
export const OPERATOR_JOB_TYPES = Object.keys(OPERATOR_JOB_PAYLOAD_SCHEMAS) as OperatorJobType[];

/** The payload an operator-started job of type `T` carries. */
export type OperatorJobPayload<T extends OperatorJobType> = z.infer<(typeof OPERATOR_JOB_PAYLOAD_SCHEMAS)[T]>;

/** Whether a job type is one an operator may start by hand. */
export function isOperatorJobType(type: string): type is OperatorJobType {
  return Object.prototype.hasOwnProperty.call(OPERATOR_JOB_PAYLOAD_SCHEMAS, type);
}

export const BackgroundJobStatusEnum = z.enum([
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'DEAD',
  'PAUSED',
  // Held until something it waits for arrives: its chat's next turn (an
  // automatic avatar refresh) or an API key for its embedding profile (an
  // embedding job). Never claimed; releasing it moves it to PENDING. Why a
  // job waits follows from its type: see `holdReasonOf`.
  'HELD',
]);
export type BackgroundJobStatus = z.infer<typeof BackgroundJobStatusEnum>;

// ============================================================================
// BACKGROUND JOB
// ============================================================================

export const BackgroundJobSchema = z.object({
  id: UUIDSchema,
  type: BackgroundJobTypeEnum,
  status: BackgroundJobStatusEnum.default('PENDING'),
  payload: z.record(z.string(), z.unknown()),               // Type-specific payload
  priority: z.number().default(0),              // Higher = more urgent
  attempts: z.number().default(0),
  maxAttempts: z.number().default(3),
  lastError: z.string().nullable().optional(),
  scheduledAt: TimestampSchema,                 // When job becomes eligible to run
  startedAt: TimestampSchema.nullable().optional(),
  completedAt: TimestampSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type BackgroundJob = z.infer<typeof BackgroundJobSchema>;

/**
 * What a held job waits for. `next-turn`: its chat's next turn (an automatic
 * avatar refresh, #598). `api-key`: an API key for the embedding profile it
 * names, whose provider needs one (#648).
 */
export type JobHoldReason = 'next-turn' | 'api-key';

/**
 * The one reason each job type that can be held waits for. A type not listed
 * here is never written `HELD`.
 */
const HOLD_REASON_BY_TYPE: Partial<Record<BackgroundJobType, JobHoldReason>> = {
  CHARACTER_AVATAR_GENERATION: 'next-turn',
  EMBEDDING_GENERATE: 'api-key',
};

/**
 * Is this job held (status `HELD`)? The claimer never takes a held job;
 * releasing it moves it to `PENDING`. Client-safe.
 */
export function isHeld(job: { status: string }): boolean {
  return job.status === 'HELD';
}

/**
 * Why a held job waits, from its type; null for a job that is not held.
 * Client-safe.
 */
export function holdReasonOf(job: { status: string; type: string }): JobHoldReason | null {
  if (!isHeld(job)) return null;
  return HOLD_REASON_BY_TYPE[job.type as BackgroundJobType] ?? 'next-turn';
}

/**
 * Is this job still held for its chat's next turn? Client-safe.
 */
export function isHeldForNextTurn(job: { status: string; type: string }): boolean {
  return holdReasonOf(job) === 'next-turn';
}

/**
 * Is this job held until its embedding profile has an API key? Client-safe.
 */
export function isHeldForApiKey(job: { status: string; type: string }): boolean {
  return holdReasonOf(job) === 'api-key';
}
