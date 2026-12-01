/**
 * The `job-result` message the child sends for every job it was handed.
 *
 * Every result carries the `attempts` value of the job as it was dispatched.
 * The parent compares it with the attempt it is tracking for that job: a
 * result from an older attempt (one that outlived a requeue) must neither
 * drop the live attempt's tracking nor change the row, and the repository
 * compare-and-sets on it (#412). Built in one place so no result can go out
 * without it.
 *
 * @module background-jobs/child/job-result-message
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import type { ChildJobResultMessage, ChildWritePayload } from '../ipc-types';

/** How the job ended, as the child reports it. */
export interface JobOutcome {
  ok: boolean;
  writes: ChildWritePayload[];
  /** What the handler handed back (`setJobResult`), when anything. */
  result?: unknown;
  error?: { message: string; stack?: string };
}

/** The result message for `job`, echoing the attempt it was dispatched with. */
export function buildJobResultMessage(
  job: Pick<BackgroundJob, 'id' | 'attempts'>,
  outcome: JobOutcome,
): ChildJobResultMessage {
  return {
    type: 'job-result',
    jobId: job.id,
    attempts: job.attempts,
    ok: outcome.ok,
    writes: outcome.writes,
    ...(outcome.result !== undefined ? { result: outcome.result } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}
