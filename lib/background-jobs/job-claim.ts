/**
 * The claim a running job holds: its row, PROCESSING on the attempt it was
 * dispatched with.
 *
 * What a job does lands only while it holds its claim. The batch it sends at
 * the end is checked in the transaction that applies it (`applyUnderClaim`,
 * `host/job-dispatcher.ts`). A call it makes to the parent as it runs names the
 * claim, and is refused without it (`dispatchHostRpc`,
 * `host/host-rpc-dispatcher.ts`). So deleting a running job's row cancels it.
 *
 * The child's entry point puts the claim in scope and `callHost` reads it from
 * here. The module stays free of the repositories: domain code loads `callHost`
 * from the server's graph too.
 *
 * @module background-jobs/job-claim
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

export interface JobClaim {
  jobId: string;
  /** The `attempts` value the job was dispatched with. */
  attempts: number;
}

/** The job's row is gone, handed back or on another attempt: nothing more is done for this one. */
export class JobNoLongerClaimedError extends Error {
  static readonly NAME = 'JobNoLongerClaimedError';

  constructor(message: string) {
    super(message);
    this.name = JobNoLongerClaimedError.NAME;
  }
}

const claimScope = processSingleton('jobs.child.claim.scope', () => new AsyncLocalStorage<JobClaim>());

/** Run a job's work with its claim in scope. */
export function runWithJobClaim<T>(claim: JobClaim, fn: () => Promise<T>): Promise<T> {
  return claimScope.run(claim, fn);
}

/** The claim of the job the caller runs in; null outside a job. */
export function currentJobClaim(): JobClaim | null {
  return claimScope.getStore() ?? null;
}
