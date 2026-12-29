/**
 * Background work stopped around a wipe.
 *
 * A replace restore and Delete All Data take away what every job was working
 * on, and a restore puts rows back under the same ids. A job that ran through
 * one would write its result into the new data. So both run inside
 * {@link withJobsSuspended}, and the wipe empties the queue with the rest
 * (`lib/backup/restore/wipe-plan.ts`).
 *
 * It holds the job processor and the interval schedulers as the lock does,
 * each hold under its own name: a restore that ends while the instance is
 * locked releases neither, nor does an unlock release a restore's.
 *
 * Server process only.
 *
 * @module background-jobs/suspension
 */

import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { resumeProcessor, suspendProcessor } from './host/processor-host';
import {
  intervalSchedulerHolders, resumeIntervalSchedulers, suspendIntervalSchedulers, type SuspensionHolder,
} from './interval-scheduler';

const log = logger.child({ module: 'jobs:suspension' });

/** A wipe was refused before it began: the job child, or a job in this process, could not be stopped. */
export class JobsStillRunningError extends Error {
  readonly code = 'JOBS_STILL_RUNNING';

  constructor() {
    super(
      'A background task could not be stopped, so nothing has been deleted. ' +
        'Try again in a minute. If this message comes back, restart Quilltap first.',
    );
    this.name = 'JobsStillRunningError';
  }
}

/**
 * Run `fn` with no job running and none starting. Running jobs get a few
 * seconds to finish and have their writes applied (`suspendProcessor`); then
 * the child is stopped. Jobs queued meanwhile wait and run afterwards. The hold
 * ends however `fn` does.
 *
 * `fn` is not called if the child is still there after it was killed: it could
 * yet send a result, to be written into the new data. Nor if a job in this
 * process runs on after it was told to stop. That throws
 * {@link JobsStillRunningError}.
 */
export async function withJobsSuspended<T>(
  reason: 'restore' | 'delete-data',
  fn: () => Promise<T>,
): Promise<T> {
  const holder: SuspensionHolder = `${reason}:${randomUUID()}`;
  log.debug('Stopping background work around a wipe', { holder });
  try {
    if (!(await suspendProcessor(holder))) {
      log.warn('Refusing a wipe: a background job could not be stopped', { holder });
      throw new JobsStillRunningError();
    }
    await suspendIntervalSchedulers(holder);
    return await fn();
  } finally {
    // What `fn` did is done: a start that fails here must not be reported as
    // its failure, nor keep the other from starting.
    for (const resume of [resumeProcessor, resumeIntervalSchedulers]) {
      try {
        resume(holder);
      } catch (error) {
        log.error('Could not start background work again after a wipe', { holder, error: getErrorMessage(error) });
      }
    }
    log.debug('Background work released after a wipe', { holder });
  }
}

/**
 * Throw unless something holds the background work for a wipe. The wipes ask
 * this before they touch anything, so a new caller that forgets
 * {@link withJobsSuspended} deletes nothing.
 *
 * It asks the schedulers' holders: the schedulers are held last, once the job
 * child is known to be gone. The lock's hold alone does not count. It goes on
 * when the child could not be stopped, and an unlock ends it at any moment.
 */
export function assertJobsSuspended(operation: string): void {
  const holders = intervalSchedulerHolders();
  if (holders.some((holder) => holder !== 'lock')) return;
  log.error('Refusing a wipe that no hold on the background work covers', { operation, holders });
  throw new Error(`${operation} must run inside withJobsSuspended; nothing has been deleted`);
}
