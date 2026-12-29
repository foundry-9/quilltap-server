/**
 * The document stores the running background job made itself.
 *
 * In the job child a new store's row is only buffered, so no read finds it
 * until the job commits. The check that a store is there before something is
 * written into it (`store-write-guard.ts`) asks here too, or a vault made for a
 * character in an autonomous room could not be filled in the same turn.
 *
 * The job child's repository proxy opens the scope around each job and notes
 * the stores. Outside a job every answer is false.
 *
 * @module mount-index/stores-made-in-job
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

const madeStores = processSingleton('mount-index.storesMadeInJob', () => new AsyncLocalStorage<Set<string>>());

/** Run one job with no stores noted yet. */
export function runWithStoresMadeInJob<T>(fn: () => Promise<T>): Promise<T> {
  return madeStores.run(new Set(), fn);
}

/** Note a store the running job made. */
export function noteStoreMadeInJob(mountPointId: string): void {
  madeStores.getStore()?.add(mountPointId);
}

/** Whether the running job made this store. */
export function isStoreMadeInJob(mountPointId: string): boolean {
  return madeStores.getStore()?.has(mountPointId) ?? false;
}
