/**
 * Background-job processor — re-export shim
 *
 * As of the 2026-05 refactor, the processor runs in a forked child process.
 * The implementation moved to `host/processor-host.ts` (lifecycle) and
 * `host/job-dispatcher.ts` (claim loop, write applier). This file is a thin
 * re-export so legacy imports keep working — see callers under `server/routes/v1/`,
 * `lib/background-jobs/`, and `lib/import/`.
 */

import { resetStuckJobs as dispatcherResetStuckJobs } from './host/job-dispatcher';
import { ensureProcessorRunning } from './host/processor-host';

export {
  ensureProcessorRunning,
  stopProcessor,
  suspendProcessor,
  resumeProcessor,
  isProcessorRunning,
  getProcessorStatus,
  wakeProcessor,
  notifyChild,
} from './host/processor-host';

/**
 * Start the processor on request (the Tasks Queue's Start Queue): an alias of
 * `ensureProcessorRunning`, which is idempotent and ends a deliberate stop.
 *
 * A static import, not a `require` at call time: in a bundle where the host
 * module is asynchronous, `require` hands back a promise, and the start
 * failed with "ensureProcessorRunning is not a function".
 */
export function startProcessor(): void {
  ensureProcessorRunning();
}

export async function resetStuckJobs(timeoutMinutes?: number): Promise<number> {
  return dispatcherResetStuckJobs(timeoutMinutes);
}

