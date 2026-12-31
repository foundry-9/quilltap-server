/**
 * The writers' guard: no write into a store that is being converted, is
 * frozen, which is what `enabled` off means (#424, #1507, #1512), or is not there.
 *
 * The rule is `assertStoreWritable` (`capabilities.ts`, pure, derived from
 * `deriveMountCapabilities`). This module is how server code asks it: it
 * loads the store when the caller holds only an id, logs a refusal, and
 * throws the `StoreShutError` (a `FileOpError('CONFLICT')`) the rule mints.
 * Every door that puts bytes into a store, takes them out, or makes, moves or
 * deletes a file or folder in one calls in here before it changes anything.
 *
 * There is one strength. A store that is switched off takes nobody's write:
 * not a person's, not a character's tool's, and not Quilltap's own records.
 * Only work that makes a store or puts it back is let through, and it says so
 * around itself (`writingThrough`, `write-through.ts`). Background work that
 * keeps records in a store asks {@link storeTakesWrites} first and leaves the
 * store alone when the answer is no.
 *
 * The conversions themselves (`conversion.ts`) write through the link
 * repository and the scanner, beneath every guarded door, so nothing here
 * stops them.
 *
 * Reads only, so it is safe in the forked job child, where the store row
 * comes from the child's read-only connection.
 *
 * @module mount-index/store-write-guard
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/locator';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { assertStoreWritable, missingStoreError, type StoreWriteVerb } from './capabilities';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut } from './file-op-error';
import { isStoreMadeInJob } from './stores-made-in-job';
import { writeThroughReason } from './write-through';

const LOG_CONTEXT = 'mount-index.store-write-guard';

export interface StoreWriteGuardContext {
  /** The door asking, for the log: `file-ops.moveFile`, `storeMountFile`, … */
  door: string;
  /** The path the write is for, when the door has one. */
  relativePath?: string;
}

/**
 * Refuse `verb` on a store the caller has already loaded. Throws
 * `StoreShutError`, naming the store and the reason, and logs it.
 */
export function guardStoreWrite(mp: DocMountPoint, verb: StoreWriteVerb, ctx: StoreWriteGuardContext): void {
  const letThrough = writeThroughReason(mp.id);
  try {
    assertStoreWritable(letThrough ? { ...mp, enabled: true } : mp, verb);
  } catch (err) {
    logger.debug('Refused a write the store cannot take right now', {
      context: LOG_CONTEXT,
      door: ctx.door,
      verb,
      mountPointId: mp.id,
      relativePath: ctx.relativePath,
      enabled: mp.enabled,
      conversionStatus: mp.conversionStatus,
      letThrough,
      reason: getErrorMessage(err),
    });
    throw err;
  }
}

/** The verbs that put something into a store. The other two find nothing to take from one that is gone. */
const PUTS_IN: ReadonlySet<StoreWriteVerb> = new Set<StoreWriteVerb>(['write', 'createFolder', 'moveIn', 'sync']);

/**
 * The store a write is for. One that is not there takes nothing in
 * (`FileOpError('MOUNT_NOT_FOUND')`): a file or folder saved under its id is in
 * no list, and a later clean-up deletes it. Null for a delete or a move out,
 * whose door then finds nothing to remove, and for a store the running job made
 * itself, whose row no read shows until the job commits.
 *
 * A store that could not be read is neither: the read's own error is thrown.
 */
export async function loadStoreForWrite(
  mountPointId: string,
  verb: StoreWriteVerb,
  ctx: Pick<StoreWriteGuardContext, 'door' | 'relativePath'>,
): Promise<DocMountPoint | null> {
  const mp = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  if (mp) return mp;
  const madeInJob = isStoreMadeInJob(mountPointId);
  const refused = PUTS_IN.has(verb) && !madeInJob;
  logger.debug('No store row for a write', {
    context: LOG_CONTEXT,
    door: ctx.door,
    verb,
    mountPointId,
    relativePath: ctx.relativePath,
    madeInJob,
    refused,
  });
  if (refused) throw missingStoreError(verb);
  return null;
}

/**
 * {@link guardStoreWrite} for a door that holds only the store's id. Answers
 * the store, or null where {@link loadStoreForWrite} does.
 */
export async function guardStoreWriteById(
  mountPointId: string,
  verb: StoreWriteVerb,
  ctx: StoreWriteGuardContext,
): Promise<DocMountPoint | null> {
  const mp = await loadStoreForWrite(mountPointId, verb, ctx);
  if (mp) guardStoreWrite(mp, verb, ctx);
  return mp;
}

/**
 * Whether a store takes a write right now, for background work that keeps
 * records in it: false when it is switched off or being converted, and the work
 * then leaves the store alone. Not a leave to write: the door asks again.
 *
 * @throws when the store cannot be read, or is not there
 */
export async function storeTakesWrites(mountPointId: string, door: string): Promise<boolean> {
  try {
    await guardStoreWriteById(mountPointId, 'write', { door });
    return true;
  } catch (err) {
    if (isStoreShut(err)) return false;
    throw err;
  }
}
