/**
 * The jobs that tidy up and repair.
 *
 * @module lib/background-jobs/definitions/housekeeping
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { JOB_TYPE_LANE } from '../job-lanes';
import type { MergedJobDefinition, UnmergedJobDefinition } from './types';

/** Prunes the LLM logs and the characters' Log by the settings as they are when it runs. */
export const LLM_LOG_CLEANUP: UnmergedJobDefinition<JobPayloads['LLM_LOG_CLEANUP']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.LLM_LOG_CLEANUP,
  lane: JOB_TYPE_LANE.LLM_LOG_CLEANUP,
  maxAttempts: 3,
  merge: { neverMerged: 'It is asked for once a day or by hand, and a second run finds nothing left to prune.' },
  serialKey: null,
};

/**
 * Re-mirrors every summarized chat's context summary into its participant
 * character vaults. One at a time: a running one is already walking every chat.
 * One attempt: the work is idempotent, but a retry would re-walk every chat.
 */
export const REGENERATE_CONVERSATION_SUMMARIES: MergedJobDefinition<JobPayloads['REGENERATE_CONVERSATION_SUMMARIES']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.REGENERATE_CONVERSATION_SUMMARIES,
  lane: JOB_TYPE_LANE.REGENERATE_CONVERSATION_SUMMARIES,
  maxAttempts: 1,
  merge: { key: () => 'all', absorbs: 'active' },
  serialKey: null,
  fields: {},
};
