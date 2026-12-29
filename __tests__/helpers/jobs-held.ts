/**
 * Run a wipe as `withJobsSuspended` lets one run, with the interval schedulers
 * held, for a suite in which no job processor runs. The real function would
 * start the processor when it lets go, and the suite would not exit.
 */

import { resumeIntervalSchedulers, suspendIntervalSchedulers } from '@/lib/background-jobs/interval-scheduler';

export async function withJobsHeld<T>(fn: () => Promise<T>): Promise<T> {
  await suspendIntervalSchedulers('delete-data:test');
  try {
    return await fn();
  } finally {
    resumeIntervalSchedulers('delete-data:test');
  }
}
