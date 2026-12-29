/**
 * One definition per job type: which process runs it, its payload, its lane and
 * attempts, what a second request does to a queued job, which jobs may not run
 * side by side, and what the parent does once one has ended.
 *
 * `enqueue` (`../queue-service.ts`) and the dispatcher go by this table. It is
 * total over the types and, for a type that merges, over the payload's fields:
 * a new type or a new field without its rule is a type error. The table holds
 * no service and starts nothing, so both processes load it.
 *
 * To add a job type: its name in `BackgroundJobTypeEnum`, then follow the type
 * errors ("Adding a job type" in docs/developer/rules/data-and-jobs.md).
 *
 * @module lib/background-jobs/definitions
 */

import type { JobPayloads } from '@/lib/schemas/job-payloads';
import type { BackgroundJobType } from '@/lib/schemas/job.types';
import {
  CHAT_DANGER_CLASSIFICATION,
  CONTEXT_SUMMARY,
  CONVERSATION_RENDER,
  SCENE_STATE_TRACKING,
  TITLE_UPDATE,
  WARDROBE_OUTFIT_ANNOUNCEMENT,
} from './chat';
import { EMBEDDING_GENERATE, EMBEDDING_REAPPLY_PROFILE, EMBEDDING_REFIT, EMBEDDING_REINDEX_ALL } from './embedding';
import { LLM_LOG_CLEANUP, REGENERATE_CONVERSATION_SUMMARIES } from './housekeeping';
import {
  CHARACTER_AVATAR_GENERATION,
  CHARACTER_HEADSHOULDERS_BACKFILL,
  STORY_BACKGROUND_GENERATION,
  WARDROBE_ITEM_IMAGE_GENERATION,
} from './images';
import {
  CARINA_MEMORY_EXTRACTION,
  DISGUISE_REVEAL_MEMORIES,
  ESTABLISHED_FACT_MEMORIES,
  MEMORY_EXTRACTION,
  MEMORY_MAINTENANCE,
  MEMORY_REGENERATE_ALL,
  MEMORY_REGENERATE_CHAT,
} from './memory';
import { AUTONOMOUS_ROOM_SCHEDULE_TICK, AUTONOMOUS_ROOM_TURN, HISTORY_SWEEP } from './rooms';
import type { JobDefinition, JobProcess } from './types';

const DEFINITIONS = {
  MEMORY_EXTRACTION,
  CONTEXT_SUMMARY,
  TITLE_UPDATE,
  LLM_LOG_CLEANUP,
  EMBEDDING_GENERATE,
  EMBEDDING_REFIT,
  EMBEDDING_REINDEX_ALL,
  EMBEDDING_REAPPLY_PROFILE,
  STORY_BACKGROUND_GENERATION,
  CHAT_DANGER_CLASSIFICATION,
  SCENE_STATE_TRACKING,
  CHARACTER_AVATAR_GENERATION,
  WARDROBE_ITEM_IMAGE_GENERATION,
  CONVERSATION_RENDER,
  MEMORY_MAINTENANCE,
  MEMORY_REGENERATE_CHAT,
  MEMORY_REGENERATE_ALL,
  WARDROBE_OUTFIT_ANNOUNCEMENT,
  AUTONOMOUS_ROOM_TURN,
  AUTONOMOUS_ROOM_SCHEDULE_TICK,
  CARINA_MEMORY_EXTRACTION,
  ESTABLISHED_FACT_MEMORIES,
  DISGUISE_REVEAL_MEMORIES,
  CHARACTER_HEADSHOULDERS_BACKFILL,
  REGENERATE_CONVERSATION_SUMMARIES,
  HISTORY_SWEEP,
};

export const JOB_DEFINITIONS: { readonly [T in BackgroundJobType]: JobDefinition<JobPayloads[T]> } = DEFINITIONS;

/** The types whose handlers run in the process `R`, as the definitions say. */
export type JobTypesRunIn<R extends JobProcess> = {
  [T in BackgroundJobType]: (typeof DEFINITIONS)[T]['runsIn'] extends R ? T : never;
}[BackgroundJobType];

/** A type's definition; undefined for a stored type this build does not know. */
export function definitionOf(type: string | undefined): JobDefinition<never> | undefined {
  if (type === undefined || !Object.hasOwn(JOB_DEFINITIONS, type)) return undefined;
  return JOB_DEFINITIONS[type as BackgroundJobType] as unknown as JobDefinition<never>;
}

export * from './types';
