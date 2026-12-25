/**
 * A free path in a store, claimed until the file is linked there.
 *
 * `resolveUniqueRelativePath` only checks. Without a claim, two concurrent
 * writes aiming at the same free path (two pictures of one item in the same
 * second, two uploads of one name into an album) would both pick it, and the
 * second `linkBlobContent` would re-point the first's link. Every writer that
 * picks a free name for a new blob goes through here: `storeMountFile`'s
 * `unique-suffix` strategy and the album saves (`lib/photos/album-picture.ts`).
 *
 * One set per process, since the routes and the bridges may each hold a
 * bundle copy of this module.
 *
 * @module mount-index/unique-path-reservation
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { resolveUniqueRelativePath } from '@/lib/file-storage/bridge-path-helpers';
import { processSingleton } from '@/lib/utils/process-singleton';
import { foldStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:UniquePathReservation');

/** Paths picked but not yet linked, as `<mountPointId>:<folded path>`. */
const reservedPaths = processSingleton('mount-index.storeFile.reservedBlobPaths', () => new Set<string>());

/** Folded as the store compares paths, so `Cover.webp` also claims `cover.webp`. */
function reservationKey(mountPointId: string, relativePath: string): string {
  return `${mountPointId}:${foldStorePath(relativePath)}`;
}

export interface PathReservation {
  relativePath: string;
  /** Call once the link exists (it then holds the path itself), or the write failed. */
  release: () => void;
}

/**
 * Pick a free path and claim it before any further await. The final
 * check-and-add is synchronous, so no other write can slip between them.
 */
export async function reserveUniquePath(mountPointId: string, desired: string): Promise<PathReservation> {
  const isReserved = (candidate: string) => reservedPaths.has(reservationKey(mountPointId, candidate));
  for (;;) {
    const relativePath = await resolveUniqueRelativePath(mountPointId, desired, isReserved);
    if (!isReserved(relativePath)) {
      const key = reservationKey(mountPointId, relativePath);
      reservedPaths.add(key);
      logger.debug('Reserved a free path for a new file', { mountPointId, desired, relativePath });
      return { relativePath, release: () => void reservedPaths.delete(key) };
    }
    logger.debug('Free path was claimed while resolving; trying again', { mountPointId, candidate: relativePath });
  }
}
