/**
 * Jobs that run in the server process.
 *
 * The queue is the same one. A type whose definition says `runsIn: 'server'`
 * is claimed by the dispatcher's loop, by the same rules, and its handler is
 * called here instead of being sent to the job child.
 *
 * What differs from a job in the child:
 *
 * - **Its writes land as it makes them.** There is no batch, so what a handler
 *   wrote before it failed stands. The end of the job is a compare-and-set on
 *   its row, as always.
 * - **It has slots of its own**, {@link SERVER_JOB_CAPS}, and never takes one of
 *   the child's.
 * - **It cannot be killed.** It is told to stop through the run it is in
 *   (`lib/process/stoppable-runs.ts`), by the lock and by {@link drainServerJobs}.
 *   A handler that does not listen runs on after its job was handed back. Until
 *   it ends it keeps its slot and its subject, so that the retry cannot run
 *   beside it, and no wipe begins.
 *
 * A child that dies, and a development restart of it, are nothing to these jobs.
 *
 * @module lib/background-jobs/host/server-runner
 */

import { getErrorMessage } from '@/lib/error-utils';
import { hasPendingWindowSkips } from '@/lib/llm/window-skips';
import { logger } from '@/lib/logger';
import { runInCleanContext } from '@/lib/process/clean-context';
import { runOperation, watchEventLoopDelay } from '@/lib/process/event-loop-delay';
import { mayRunsBegin, runStoppable, RunStoppedError, wasCurrentRunInterrupted } from '@/lib/process/stoppable-runs';
import type { BackgroundJob, BackgroundJobType } from '@/lib/schemas/types';
import { processSingleton } from '@/lib/utils/process-singleton';
import { activityKindForJobType } from '../activity-kinds';
import { runAttributedToJob } from '../activity-registry';
import { JOB_DEFINITIONS } from '../definitions';
import { loadServerHandler } from '../handlers/registry';
import {
  CHILD_DRAIN_TIMEOUT_MS,
  CHILD_KILL_GRACE_MS,
  CHILD_SHUTDOWN_KILL_GRACE_MS,
  settlesWithin,
  STOP_REASONS,
  type StopPurpose,
} from './stop-limits';

const log = logger.child({ module: 'jobs:server-runner' });

/**
 * How many jobs run in the server at once. Rooms have two places to themselves
 * and every other type shares one, so two sweeps cannot hold up every room, nor
 * two rooms every sweep.
 */
export const SERVER_JOB_CAPS = { room: 2, other: 1 } as const;

const poolOf = (type: BackgroundJobType): keyof typeof SERVER_JOB_CAPS =>
  (type === 'AUTONOMOUS_ROOM_TURN' ? 'room' : 'other');

/** How a job's handler ended. `not-begun`: the lock came between its claim and its start. */
export type ServerJobEnd = { kind: 'done' } | { kind: 'failed'; error: string } | { kind: 'not-begun' };

/** What the dispatcher does for the jobs here: it alone changes rows of the queue. Never imported, since it imports this module. */
export interface ServerJobQueue {
  recordEnd(job: BackgroundJob, end: ServerJobEnd): Promise<void>;
  /** Hand jobs back through the ordinary failure path. */
  fail(jobs: readonly BackgroundJob[], reason: string): Promise<void>;
  /** A slot is free. */
  wake(): void;
}

interface ServerRun {
  readonly job: BackgroundJob;
  readonly queue: ServerJobQueue;
  readonly stop: AbortController;
  /**
   * `recording`: the handler has ended and the row is being changed.
   * `handed-back`: the row went back to the queue and the handler has not ended.
   */
  phase: 'running' | 'recording' | 'handed-back';
  /** Settles when the handler has ended and its end is recorded. Never rejects. */
  done: Promise<void>;
}

const state = processSingleton('jobs.serverRunner', () => ({
  runs: new Set<ServerRun>(),
  /** Claims under way that may bring a job to run here; a drain waits for them. */
  claims: new Set<Promise<void>>(),
}));

// ============================================================================
// What the claim loop asks
// ============================================================================

/** The jobs whose handlers have not ended here, or whose end is not recorded yet. */
export function serverJobs(): BackgroundJob[] {
  return [...state.runs].map(run => run.job);
}

/**
 * The types that run here and have a free slot. None while the instance is
 * locked or locking: the claim would spend an attempt on a job that may not begin.
 */
export function claimableServerTypes(): BackgroundJobType[] {
  if (!mayRunsBegin()) return [];
  const taken = { room: 0, other: 0 };
  for (const { job } of state.runs) taken[poolOf(job.type)]++;
  return (Object.keys(JOB_DEFINITIONS) as BackgroundJobType[]).filter(
    type => JOB_DEFINITIONS[type].runsIn === 'server' && taken[poolOf(type)] < SERVER_JOB_CAPS[poolOf(type)],
  );
}

/**
 * Say that a claim is being made that may bring a job here. The function
 * returned says that it is over: the job was started, or there was none.
 */
export function beginServerClaim(): () => void {
  let end!: () => void;
  const claim = new Promise<void>(resolve => { end = resolve; });
  state.claims.add(claim);
  return () => {
    state.claims.delete(claim);
    end();
  };
}

// ============================================================================
// One job
// ============================================================================

/**
 * Run a claimed job here. It starts in no scope of the caller's: an enqueue
 * wakes the claim loop from inside a reply, a room's run or a dry scope, and
 * the job must not take their stop signal, run id or discarded writes along.
 */
export function startServerJob(job: BackgroundJob, queue: ServerJobQueue): void {
  log.info('Running job in the server', { jobId: job.id, type: job.type, attempts: job.attempts });
  runInCleanContext(() => {
    const run: ServerRun = { job, queue, stop: new AbortController(), phase: 'running', done: Promise.resolve() };
    state.runs.add(run);
    run.done = runToItsEnd(run);
  });
}

async function runToItsEnd(run: ServerRun): Promise<void> {
  const { job } = run;
  const end = await runHandler(run);
  if (run.phase === 'handed-back') {
    log.warn('The handler of a job that was handed back has ended; its slot is free again', { jobId: job.id, type: job.type, end: end.kind });
  } else {
    run.phase = 'recording';
    try {
      await run.queue.recordEnd(job, end);
    } catch (error) {
      // The row stays PROCESSING, for the stuck sweep.
      log.error('Could not record how a job in the server ended', { jobId: job.id, type: job.type, error: getErrorMessage(error) });
    }
  }
  state.runs.delete(run);
  run.queue.wake();
}

async function runHandler({ job, stop }: ServerRun): Promise<ServerJobEnd> {
  let begun = false;
  const delay = watchEventLoopDelay();
  try {
    await runStoppable(`job:${job.type}`, async () => {
      begun = true;
      const handler = await loadServerHandler(job.type);
      // The row is the job's count on its toolbar chip, as in the child.
      await runAttributedToJob(activityKindForJobType(job.type), () => runOperation(job.type, () => handler(job)));
      // A handler that caught the stop and went on with less has not done its work.
      if (wasCurrentRunInterrupted()) throw new RunStoppedError();
      await tellOfWindowSkips(job);
    }, { operation: false, stopOn: stop.signal });
    return { kind: 'done' };
  } catch (error) {
    if (!begun) return { kind: 'not-begun' };
    const message = error instanceof RunStoppedError && stop.signal.aborted ? String(stop.signal.reason) : getErrorMessage(error);
    log.warn('Job handler threw', { jobId: job.id, type: job.type, error: message });
    return { kind: 'failed', error: message };
  } finally {
    const { p50Ms, p99Ms, maxMs } = delay.stop();
    log.debug('Event loop delay while a job ran in the server', { jobId: job.id, type: job.type, p50Ms, p99Ms, maxMs });
  }
}

/** Tell the chats of calls this process could not send for their size (#772). The job's work stands without it. */
async function tellOfWindowSkips(job: BackgroundJob): Promise<void> {
  if (!hasPendingWindowSkips()) return;
  try {
    const { postWindowSkipNotices } = await import('@/lib/services/prospero-notifications/writer');
    await postWindowSkipNotices();
  } catch (error) {
    log.warn('Could not post the notices of skipped calls after a job', { jobId: job.id, type: job.type, error: getErrorMessage(error) });
  }
}

// ============================================================================
// Stopping
// ============================================================================

/** Is a job here that has not ended, or on its way? */
export function hasServerJobs(): boolean {
  return state.runs.size > 0 || state.claims.size > 0;
}

/**
 * Let the jobs here end, as the job child is let end theirs: wait
 * {@link CHILD_DRAIN_TIMEOUT_MS}, tell those that are left to stop, wait a
 * moment, and hand back what still runs through the ordinary failure path.
 * Stop the claim loop first. Never rejects.
 *
 * Resolves true once no handler runs here. False when one runs on although its
 * job was handed back: it can still write.
 */
export async function drainServerJobs(purpose: StopPurpose): Promise<boolean> {
  if (!hasServerJobs()) return true;
  log.info('Waiting for the jobs in the server to finish', {
    purpose,
    jobs: serverJobs().map(job => ({ jobId: job.id, type: job.type })),
    timeoutMs: CHILD_DRAIN_TIMEOUT_MS,
  });
  if (await settlesWithin(allEnded(), CHILD_DRAIN_TIMEOUT_MS)) return true;

  const reason = STOP_REASONS[purpose];
  const running = () => [...state.runs].filter(run => run.phase === 'running');
  log.warn('Jobs in the server did not finish in time; telling them to stop', { purpose, jobs: running().map(run => run.job.id) });
  for (const run of running()) run.stop.abort(reason);
  if (await settlesWithin(allEnded(), purpose === 'shutdown' ? CHILD_SHUTDOWN_KILL_GRACE_MS : CHILD_KILL_GRACE_MS)) return true;

  const left = running();
  for (const run of left) run.phase = 'handed-back';
  if (left.length > 0) await left[0].queue.fail(left.map(run => run.job), reason);
  await Promise.all([...state.runs].filter(run => run.phase === 'recording').map(run => run.done));
  if (!hasServerJobs()) return true;
  log.error('A job in the server runs on after it was told to stop', {
    purpose,
    jobs: serverJobs().map(job => ({ jobId: job.id, type: job.type })),
  });
  return false;
}

async function allEnded(): Promise<void> {
  while (hasServerJobs()) await Promise.all([...state.claims, ...[...state.runs].map(run => run.done)]);
}
