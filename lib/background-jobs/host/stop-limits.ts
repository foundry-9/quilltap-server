/**
 * How long a stop waits for the jobs that run, in the job child
 * (`processor-host.ts`) and in the server (`server-runner.ts`), and what a job
 * that did not finish is told.
 *
 * @module lib/background-jobs/host/stop-limits
 */

/**
 * How long the jobs that run may take to finish before the child is killed and
 * those in the server are told to stop. Under the process lifecycle's whole
 * drain window (`SHUTDOWN_DRAIN_TIMEOUT_MS`, five seconds), so a job that
 * finishes just in time still has its writes applied before the databases close.
 */
export const CHILD_DRAIN_TIMEOUT_MS = 4_000;

/** How long a stop then waits: for the killed child to close, and for the jobs that were told to stop. */
export const CHILD_KILL_GRACE_MS = 1_000;

/**
 * The same at a shutdown. Shorter than {@link CHILD_KILL_GRACE_MS}: it must fit,
 * with the hand-back of the jobs, in what is left of the lifecycle's drain
 * window after {@link CHILD_DRAIN_TIMEOUT_MS}.
 */
export const CHILD_SHUTDOWN_KILL_GRACE_MS = 400;

/** Why the jobs are being stopped. */
export type StopPurpose = 'shutdown' | 'stop' | 'suspend';

/** What a job that did not finish is given as its error, in either process. */
export const STOP_REASONS: Record<StopPurpose, string> = {
  shutdown: 'Quilltap shut down before the job finished',
  stop: 'The Tasks Queue was stopped before the job finished',
  suspend: 'Background jobs were stopped before the job finished',
};

/** Resolve true when `promise` settles within `ms`, false when time runs out first. */
export function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => { clearTimeout(timer); resolve(true); },
      () => { clearTimeout(timer); resolve(true); },
    );
  });
}
