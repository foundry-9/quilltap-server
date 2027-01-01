/**
 * The sets of job statuses code asks about, each with a name.
 *
 * A list of statuses written where it is used forgets one: FAILED reads like an
 * end, but a job in it waits for its retry. It always has attempts left, because
 * the last failure writes DEAD (`markFailed`, `resetStuckJobs`). Pick the set by
 * what the question means. `job-status-sets.test.ts` fails on a list written by
 * hand anywhere else.
 *
 * This module imports only types, so a browser bundle and the CLI can load it.
 *
 * @module schemas/job-status-sets
 */

import type { BackgroundJobStatus } from './job.types';

type StatusSet = readonly BackgroundJobStatus[];

/** The claimer may take it once its `scheduledAt` has come. */
export const CLAIMABLE: StatusSet = ['PENDING', 'FAILED'];

/** It has not read its inputs, or will read them again. */
export const WAITING: StatusSet = CLAIMABLE;

/** A handler has it. */
export const RUNNING: StatusSet = ['PROCESSING'];

/** It runs now or will run without anybody doing anything. */
export const QUEUED_OR_RUNNING: StatusSet = [...WAITING, ...RUNNING];

/** It can still run: also a job the operator paused, or one held for an event. */
export const UNFINISHED: StatusSet = [...QUEUED_OR_RUNNING, 'PAUSED', 'HELD'];

/** It was asked for and has not succeeded: it can still run, or was given up, as a job broken off by a restart is. */
export const NOT_COMPLETED: StatusSet = [...UNFINISHED, 'DEAD'];

/** It will never run again: it succeeded, gave up or was cancelled. */
export const FINISHED: StatusSet = ['COMPLETED', 'DEAD'];
