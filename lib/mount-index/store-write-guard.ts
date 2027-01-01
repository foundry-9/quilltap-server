/**
 * The writers' guard: no write into a store that is being converted, is
 * frozen, which is what `enabled` off means (#424, #1507, #1512), or is not there,
 * and nothing new into the vault of an archived character (S10.P8).
 *
 * The rule is `assertStoreWritable` (`capabilities.ts`, pure, derived from
 * `deriveMountCapabilities`). This module is how server code asks it: it
 * loads the store when the caller holds only an id, logs a refusal, and
 * throws the `StoreShutError` (a `FileOpError('CONFLICT')`) the rule mints.
 * Every door that puts bytes into a store, takes them out, or makes, moves or
 * deletes a file or folder in one calls in here before it changes anything.
 *
 * An archived character's vault refuses what puts something in, and lets a delete, a
 * move out and a re-chunk through, but for the one file that a wake cannot do without. Whose vault a store is costs a read of the
 * characters (`archived-owner.ts`), so the guard is asynchronous. **Await it**: a call
 * that is not awaited refuses nothing (`store-write-guard-chokepoint.test.ts`).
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
import { assertStoreWritable, missingStoreError, putsIn, type StoreWriteVerb } from './capabilities';
import { isNeededToWake, leavingRefusal, missingToWake } from './needed-to-wake';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut, StoreShutError } from './file-op-error';
import { storeOwnerOf } from './archived-owner';
import { isStoreMadeInJob } from './stores-made-in-job';
import { writeThroughReason } from './write-through';

const LOG_CONTEXT = 'mount-index.store-write-guard';

export interface StoreWriteGuardContext {
  /** The door asking, for the log: `file-ops.moveFile`, `storeMountFile`, … */
  door: string;
  /** The path the write is for, when the door has one. A delete and a move out say it: one file of an archived character's vault may not go. */
  relativePath?: string;
  /** The file stays where it is: a `moveOut` that links it elsewhere. */
  fileStays?: boolean;
}

/** Refuse a change of an archived character's record file, with the truth about it, when the vault has none ({@link missingToWake}). */
async function refuseWhenMissingToWake(mp: DocMountPoint, relativePath: string | undefined): Promise<void> {
  if (relativePath === undefined || !isNeededToWake(relativePath)) return;
  const record = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, relativePath));
  if (!record) throw new StoreShutError(missingToWake(mp, relativePath));
}

/**
 * Refuse `verb` on a store the caller has already loaded. Throws
 * `StoreShutError`, naming the store and the reason, and logs it. An owner that
 * cannot be read refuses too, with the read's own error.
 */
export async function guardStoreWrite(mp: DocMountPoint, verb: StoreWriteVerb, ctx: StoreWriteGuardContext): Promise<void> {
  const letThrough = writeThroughReason(mp.id, 'frozen');
  const standing = letThrough ? { ...mp, enabled: true } : mp;
  let ownerArchived = false;
  try {
    // What the row says goes first, and needs no other read.
    assertStoreWritable(standing, verb, { ownerArchived });
    if (writeThroughReason(mp.id, 'archived')) return;
    if (putsIn(verb)) {
      ({ ownerArchived } = await storeOwnerOf(mp));
      if (ownerArchived) await refuseWhenMissingToWake(mp, ctx.relativePath);
      assertStoreWritable(standing, verb, { ownerArchived });
    } else if ((verb === 'delete' || verb === 'moveOut') && !ctx.fileStays && ctx.relativePath !== undefined && isNeededToWake(ctx.relativePath)) {
      const refusal = leavingRefusal(mp, verb, ctx.relativePath, await storeOwnerOf(mp));
      if (refusal) {
        await refuseWhenMissingToWake(mp, ctx.relativePath);
        throw new StoreShutError(refusal);
      }
    }
  } catch (err) {
    logger.debug('Refused a write the store cannot take right now', {
      context: LOG_CONTEXT,
      door: ctx.door,
      verb,
      mountPointId: mp.id,
      relativePath: ctx.relativePath,
      enabled: mp.enabled,
      conversionStatus: mp.conversionStatus,
      ownerArchived,
      letThrough,
      reason: getErrorMessage(err),
    });
    throw err;
  }
}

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
  const refused = putsIn(verb) && !madeInJob;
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
  if (mp) await guardStoreWrite(mp, verb, ctx);
  return mp;
}

/**
 * Whether a store takes a write right now, for background work that keeps
 * records in it: false when it is switched off, being converted or an archived
 * character's, and the work then leaves the store alone. Work that only removes
 * something says so (`delete`), and an archived character's vault lets it. Not a
 * leave to write: the door asks again.
 *
 * @throws when the store or its owner cannot be read, or the store is not there and
 *   something was to be put in
 */
export async function storeTakesWrites(mountPointId: string, door: string, verb: 'write' | 'delete' = 'write'): Promise<boolean> {
  try {
    await guardStoreWriteById(mountPointId, verb, { door });
    return true;
  } catch (err) {
    if (isStoreShut(err)) return false;
    throw err;
  }
}
