/**
 * Several writes of a background job that are one change: made together by the
 * parent, or none of them.
 *
 * The job child only buffers its writes, and the parent makes them when the job is
 * done. A document store may be switched off in between, and a write into it is then
 * left out. Something moved from one store to another is a write in each: with one
 * of the two left out it would be lost, or be in both places. So each write that is
 * buffered inside {@link asOneChange} carries the same mark (`oneChange` on
 * `ChildWritePayload`), and the parent leaves out all of them when it must leave out
 * one (`changesLeftOut`, `lib/background-jobs/host/shut-stores.ts`).
 *
 * Outside the job child a write is made at once, and whoever makes several takes
 * them back itself; there the door only runs its work.
 *
 * @module process/one-change
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isJobChild } from '@/lib/process/runtime';
import { processSingleton } from '@/lib/utils/process-singleton';

const changes = processSingleton('process.oneChange', () => new AsyncLocalStorage<string>());

/** Run `work`, whose buffered writes are one change. Inside another change it is part of that one. */
export function asOneChange<T>(work: () => Promise<T>): Promise<T> {
  return !isJobChild() || changes.getStore() ? work() : changes.run(randomUUID(), work);
}

/** The change the running code is part of, for the job child's buffer; undefined for a write of its own. */
export function currentChange(): string | undefined {
  return changes.getStore();
}
