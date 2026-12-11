/**
 * The writers' guard: no write into a store that is being converted or is
 * disabled (#424).
 *
 * The rule is `assertStoreWritable` (`capabilities.ts`, pure, derived from
 * `deriveMountCapabilities`). This module is how server code asks it: it
 * loads the store when the caller holds only an id, logs a refusal, and
 * throws the `FileOpError('CONFLICT')` the rule mints. Every door that puts
 * bytes into a store, takes them out, or makes, moves or deletes a file or
 * folder in one calls in here before it changes anything.
 *
 * Two strengths, chosen by the door and never by a request:
 *
 *  - the default refuses a store that is mid-conversion or disabled. The
 *    doors an operator or a character reaches use it: the store browser's and
 *    the CLI's file and folder operations, the upload routes, the document
 *    core, the doc tools.
 *  - `allowDisabled` refuses only a store that is mid-conversion. Quilltap's
 *    own record-keeping uses it (the database store's doors beneath every
 *    vault, scenario and summary writer; the image and upload bridges), since
 *    a character's own files have always been written whatever its vault's
 *    `enabled` flag says, and a restore must be able to put files back.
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
import { assertStoreWritable, type StoreWritableOptions, type StoreWriteVerb } from './capabilities';
import { getErrorMessage } from '@/lib/error-utils';

const LOG_CONTEXT = 'mount-index.store-write-guard';

export interface StoreWriteGuardContext extends StoreWritableOptions {
  /** The door asking, for the log: `file-ops.moveFile`, `storeMountFile`, … */
  door: string;
  /** The path the write is for, when the door has one. */
  relativePath?: string;
}

/**
 * Refuse `verb` on a store the caller has already loaded. Throws
 * `FileOpError('CONFLICT')`, naming the store and the reason, and logs it.
 */
export function guardStoreWrite(mp: DocMountPoint, verb: StoreWriteVerb, ctx: StoreWriteGuardContext): void {
  try {
    assertStoreWritable(mp, verb, { allowDisabled: ctx.allowDisabled });
  } catch (err) {
    logger.debug('Refused a write the store cannot take right now', {
      context: LOG_CONTEXT,
      door: ctx.door,
      verb,
      mountPointId: mp.id,
      relativePath: ctx.relativePath,
      enabled: mp.enabled,
      conversionStatus: mp.conversionStatus,
      allowDisabled: ctx.allowDisabled === true,
      reason: getErrorMessage(err),
    });
    throw err;
  }
}

/**
 * {@link guardStoreWrite} for a door that holds only the store's id. Answers
 * the store, or null when there is no such store: the door's own "not found"
 * handling follows, as it did before.
 */
export async function guardStoreWriteById(
  mountPointId: string,
  verb: StoreWriteVerb,
  ctx: StoreWriteGuardContext,
): Promise<DocMountPoint | null> {
  const mp = await getRepositories().docMountPoints.findById(mountPointId);
  if (!mp) {
    logger.debug('No store row to check before a write; leaving it to the door', {
      context: LOG_CONTEXT,
      door: ctx.door,
      verb,
      mountPointId,
    });
    return null;
  }
  guardStoreWrite(mp, verb, ctx);
  return mp;
}
