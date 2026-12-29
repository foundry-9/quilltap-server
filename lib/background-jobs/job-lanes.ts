/**
 * Job lanes — the one table that decides what outranks what in the queue.
 *
 * `background_jobs.priority` holds a lane: the claimer takes the highest
 * priority first and, within a lane, the oldest job. Nothing else writes a
 * priority; an enqueue either takes the lane this table gives its type and
 * payload, or names another lane with `EnqueueJobOptions.lane`.
 *
 * When to pass `lane`:
 *
 *   - **Demote** work that a scheduled scan, a start-up task or a rebuild
 *     queued: `{ lane: 'backfill' }`.
 *   - **Pass along** a running job's own lane to follow-on work that belongs
 *     to the same request: `{ lane: laneOfJob(job) }`.
 *   - Never promote. If a job type needs to rank higher, change the table.
 *
 * A deduped enqueue that a waiting job absorbs raises that job to the lane the
 * request would have had, and never lowers it (`enqueueDeduped`, #1010): work
 * a scan demoted keeps its place only until somebody asks for it.
 *
 * `JOB_TYPE_LANE` is a **total** `Record<BackgroundJobType, …>` on purpose:
 * adding a job type without ranking it is a type error.
 *
 * Client-safe — imports nothing but types (the Tasks Queue card reads it).
 * Design of record: docs/developer/features/complete/jobs-4-15-priority-lanes.md.
 *
 * @module lib/background-jobs/job-lanes
 */

import type { BackgroundJob, BackgroundJobType } from '@/lib/schemas/job.types';

/** The lanes, in claim order. */
export const JOB_LANES = ['foreground', 'indexing', 'conversation', 'backfill'] as const;

export type JobLane = (typeof JOB_LANES)[number];

/**
 * The stored `priority` for each lane. Higher is claimed first. Values start
 * at 100 so that nothing an older build wrote (10, 0, -1, -2) reads as a lane.
 */
export const LANE_PRIORITY: Record<JobLane, number> = {
  foreground: 400,
  indexing: 300,
  conversation: 200,
  backfill: 100,
};

/** The grain a MEMORY_EXTRACTION job runs at. */
export type MemoryExtractionPass = 'turn' | 'other-fold' | 'episode-fold' | 'scene-close';

/** A payload's grain, reading the pre-Phase-D flags of rows still in the queue. */
export function memoryExtractionPassOf(payload: {
  pass?: MemoryExtractionPass;
  foldEpisodeCatchup?: boolean;
  foldOtherCatchup?: boolean;
}): MemoryExtractionPass {
  if (payload.pass) return payload.pass;
  if (payload.foldEpisodeCatchup) return 'episode-fold';
  if (payload.foldOtherCatchup) return 'other-fold';
  return 'turn';
}

/**
 * Whether a MEMORY_EXTRACTION payload is a live turn that can still grow:
 * another line may be spoken in it after its extraction has started. An
 * anchored turn ends at its anchor, and a backfill reads its turn whole.
 */
export function isOpenEndedTurnExtraction(payload: Parameters<typeof memoryExtractionPassOf>[0] & {
  turnOpenerMessageId?: string | null;
  extractionAnchorMessageId?: string | null;
  extractAfterMessageId?: string | null;
  backfill?: boolean;
}): boolean {
  return memoryExtractionPassOf(payload) === 'turn'
    && payload.backfill !== true
    && !payload.extractionAnchorMessageId
    && !payload.extractAfterMessageId;
}

type LaneRule = JobLane | ((payload: Record<string, unknown>) => JobLane);

/**
 * A live turn's extraction waits with the room turns; a rebuild of history or
 * a fold pass's catch-up is backfill. A payload with neither marker (a row
 * from an older build) reads as live.
 */
function memoryExtractionLane(payload: Record<string, unknown>): JobLane {
  if (payload.backfill === true) return 'backfill';
  const pass = memoryExtractionPassOf(payload as Parameters<typeof memoryExtractionPassOf>[0]);
  // A scene close's memories follow the operator's own act, like a live turn's.
  return pass === 'turn' || pass === 'scene-close' ? 'conversation' : 'backfill';
}

/**
 * Chunk, mount and help-doc embeddings keep search current. Memory embeddings
 * are only ever queued by a backfill, repair, import or reindex (live
 * admission embeds inline). A missing `entityType` takes the safest reading.
 */
function embeddingGenerateLane(payload: Record<string, unknown>): JobLane {
  switch (payload.entityType) {
    case 'CONVERSATION_CHUNK':
    case 'MOUNT_CHUNK':
    case 'HELP_DOC':
      return 'indexing';
    default:
      return 'backfill';
  }
}

/** The default lane of every job type. Total on purpose. */
export const JOB_TYPE_LANE: Record<BackgroundJobType, LaneRule> = {
  // ── foreground: what the operator sees change in a chat ──────────────────
  TITLE_UPDATE: 'foreground',
  SCENE_STATE_TRACKING: 'foreground',
  CONTEXT_SUMMARY: 'foreground',
  CHAT_DANGER_CLASSIFICATION: 'foreground',
  STORY_BACKGROUND_GENERATION: 'foreground',
  CHARACTER_AVATAR_GENERATION: 'foreground',
  WARDROBE_ITEM_IMAGE_GENERATION: 'foreground',
  WARDROBE_OUTFIT_ANNOUNCEMENT: 'foreground',
  // A once-a-minute scan with no model call; a late tick skips a room's slot.
  AUTONOMOUS_ROOM_SCHEDULE_TICK: 'foreground',

  // ── indexing: rendering and embedding, no chat-model calls ───────────────
  CONVERSATION_RENDER: 'indexing',
  EMBEDDING_GENERATE: embeddingGenerateLane,
  EMBEDDING_REFIT: 'indexing',
  // The wrapper only: every job it fans out is backfill.
  EMBEDDING_REINDEX_ALL: 'indexing',
  EMBEDDING_REAPPLY_PROFILE: 'indexing',

  // ── conversation: room turns and the live memory work that follows ───────
  AUTONOMOUS_ROOM_TURN: 'conversation',
  MEMORY_EXTRACTION: memoryExtractionLane,
  CARINA_MEMORY_EXTRACTION: 'conversation',
  ESTABLISHED_FACT_MEMORIES: 'conversation',
  DISGUISE_REVEAL_MEMORIES: 'conversation',

  // ── backfill: rebuilds, maintenance, housekeeping ────────────────────────
  MEMORY_REGENERATE_CHAT: 'backfill',
  MEMORY_REGENERATE_ALL: 'backfill',
  MEMORY_MAINTENANCE: 'backfill',
  // A daily read of idle chats; nobody waits on it.
  HISTORY_SWEEP: 'backfill',
  REGENERATE_CONVERSATION_SUMMARIES: 'backfill',
  CHARACTER_HEADSHOULDERS_BACKFILL: 'backfill',
  LLM_LOG_CLEANUP: 'backfill',
};

/** The default lane for a job, from its type and payload. Pure. */
export function laneForJob(type: BackgroundJobType, payload: Record<string, unknown> | null | undefined): JobLane {
  const rule = JOB_TYPE_LANE[type];
  return typeof rule === 'function' ? rule(payload ?? {}) : rule;
}

export function priorityForLane(lane: JobLane): number {
  return LANE_PRIORITY[lane];
}

/** The lane a stored priority names, or null for a value no lane uses. */
export function laneForPriority(priority: number): JobLane | null {
  return JOB_LANES.find(lane => LANE_PRIORITY[lane] === priority) ?? null;
}

/** The lane a running job was queued in, for its follow-on jobs. Undefined for an unknown priority. */
export function laneOfJob(job: Pick<BackgroundJob, 'priority'>): JobLane | undefined {
  return laneForPriority(job.priority) ?? undefined;
}

/** Display metadata for the Tasks Queue card, in claim order. */
export const LANE_DISPLAY: readonly { lane: JobLane; label: string; title: string }[] = [
  {
    lane: 'foreground',
    label: 'Front of House',
    title: 'Titles, scenery and portraits: whatever the room is waiting to see. Attended to first.',
  },
  {
    lane: 'indexing',
    label: 'The Card Catalogue',
    title: 'Rendering and indexing, that the stacks may be searched. Brisk work, done second.',
  },
  {
    lane: 'conversation',
    label: 'The Parlour',
    title: "The rooms' own turns, and the memories made of them. They wait upon the above.",
  },
  {
    lane: 'backfill',
    label: 'The Cellar',
    title: 'Rebuilds, tidying and other long labours, taken up when nothing else is asking.',
  },
];

/** The display entry for a stored priority, or undefined when it names no lane (no badge is shown). */
export function laneDisplayForPriority(priority: number): (typeof LANE_DISPLAY)[number] | undefined {
  const lane = laneForPriority(priority);
  return lane ? LANE_DISPLAY.find(entry => entry.lane === lane) : undefined;
}
