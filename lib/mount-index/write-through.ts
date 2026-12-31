/**
 * The few pieces of work that write into a document store although it is
 * switched off.
 *
 * A store that is switched off takes no write: not a person's, not a
 * character's, and not Quilltap's own records (#1507). What is left is work that
 * makes the store or puts it back, and that would leave it half made if it
 * stopped. Such work says so once, around itself, with its reason, and
 * everything beneath it that asks the writers' guard is let through:
 *
 *  - `restore`: a restore puts back every store as the backup has it, and the
 *    ones that were switched off with the rest.
 *  - `import`: an import fills a store that it has just made, which the file may
 *    say is switched off. Its scope names those stores (`into`), so one that was
 *    here before is refused as ever.
 *  - `migration`: a migration moves records from one place to another, and drops
 *    the old place when it is done.
 *  - `begun-sync`: a directory sync that asked the guard before its first change
 *    finishes, because one stopped between the two halves of a change loses text.
 *
 * A store that is being converted still refuses every one of them. A conversion
 * and the delete of a whole store need no reason: they write beneath the guarded
 * doors.
 *
 * This is a scope and not an argument, so it reaches every door beneath the work
 * and no caller has to hand it on. It ends with the work: a timer or a detached
 * task that was started inside is let through no longer than that. It is never
 * entered because of a request's own data. `store-write-guard-chokepoint.test.ts` lists the files that
 * enter it.
 *
 * @module mount-index/write-through
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

/** Why a piece of work may write into a store that is switched off. */
export type WriteThroughReason = 'restore' | 'import' | 'migration' | 'begun-sync';

interface WriteThrough {
  reason: WriteThroughReason;
  into?: (mountPointId: string) => boolean;
  ended: boolean;
}

const scope = processSingleton('mount-index.writeThrough.scope', () => new AsyncLocalStorage<WriteThrough>());

/**
 * Run `work`; the stores it writes to take the writes although they are switched
 * off. With `into`, only the stores it answers true for.
 */
export async function writingThrough<T>(
  reason: WriteThroughReason,
  work: () => Promise<T>,
  into?: (mountPointId: string) => boolean,
): Promise<T> {
  const entered: WriteThrough = { reason, into, ended: false };
  try {
    return await scope.run(entered, work);
  } finally {
    entered.ended = true;
  }
}

/** Why the running work is let through into this store, or undefined for all ordinary work. */
export function writeThroughReason(mountPointId: string): WriteThroughReason | undefined {
  const entered = scope.getStore();
  if (!entered || entered.ended || (entered.into && !entered.into(mountPointId))) return undefined;
  return entered.reason;
}
