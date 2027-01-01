/**
 * The few pieces of work that write into a document store although it is
 * switched off, or is the vault of an archived character.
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
 *  - `putting-back`: a move or a copy of several files that failed part-way takes
 *    back what it had done. The files go where they were, which is nothing new; left
 *    undone, they would be in two stores. Its scope names the stores it was between, and
 *    only a file that is still what was moved or copied goes back or is taken away.
 *
 * The vault of an archived character takes nothing new either (S10.P8), and the same
 * five pass there: a restore and an import bring such a vault in with its character.
 * One more passes there and nowhere else:
 *
 *  - `wake`: the character is being brought back, and the files of the archive go into
 *    the vault before the character is awake, so that a wake that fails leaves an
 *    archived character. Its scope names that vault. A vault that is frozen as well
 *    refuses it.
 *
 * A store that is being converted still refuses every one of them. A conversion
 * and the delete of a whole store need no reason: they write beneath the guarded
 * doors.
 *
 * This is a scope and not an argument, so it reaches every door beneath the work
 * and no caller has to hand it on. It ends with the work: a timer or a detached
 * task that was started inside is let through no longer than that. A scope inside
 * another adds to it: a wake runs an import. It is never
 * entered because of a request's own data. `store-write-guard-chokepoint.test.ts` lists the files that
 * enter it.
 *
 * @module mount-index/write-through
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

/** Why a piece of work may write into a store that takes no write. */
export type WriteThroughReason = 'restore' | 'import' | 'migration' | 'begun-sync' | 'putting-back' | 'wake';

/** What stands in the way of the write: the store is frozen, or its owner is archived. */
export type ShutBy = 'frozen' | 'archived';

/**
 * The reasons that open an archived character's vault and no frozen store.
 * `putting-back` would be one more here, if a frozen store is not to be opened for it.
 */
const ARCHIVED_ONLY: ReadonlySet<WriteThroughReason> = new Set<WriteThroughReason>(['wake']);

const passes = (reason: WriteThroughReason, by: ShutBy): boolean => by === 'archived' || !ARCHIVED_ONLY.has(reason);

interface WriteThrough {
  reason: WriteThroughReason;
  into?: (mountPointId: string) => boolean;
  ended: boolean;
  /** The scope that this one was entered in. */
  outer?: WriteThrough;
}

const scope = processSingleton('mount-index.writeThrough.scope', () => new AsyncLocalStorage<WriteThrough>());

/**
 * Run `work`; the stores it writes to take the writes although they are switched
 * off or their owner is archived. With `into`, only the stores it answers true for.
 */
export async function writingThrough<T>(
  reason: WriteThroughReason,
  work: () => Promise<T>,
  into?: (mountPointId: string) => boolean,
): Promise<T> {
  const entered: WriteThrough = { reason, into, ended: false, outer: scope.getStore() };
  try {
    return await scope.run(entered, work);
  } finally {
    entered.ended = true;
  }
}

/** Why the running work is let through into this store, past what shuts it, or undefined for all ordinary work. */
export function writeThroughReason(mountPointId: string, by: ShutBy): WriteThroughReason | undefined {
  for (let entered = scope.getStore(); entered; entered = entered.outer) {
    if (!entered.ended && passes(entered.reason, by) && (!entered.into || entered.into(mountPointId))) return entered.reason;
  }
  return undefined;
}
