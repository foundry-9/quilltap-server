/**
 * A free path in a store, claimed until the file is linked there.
 *
 * `resolveUniqueRelativePath` only checks. Without a claim, two concurrent
 * writes aiming at the same free path (two pictures of one item in the same
 * second, two uploads of one name into an album) would both pick it, and the
 * second `linkBlobContent` would re-point the first's link. A claim is only seen
 * by writers that ask for a free name, so the write itself is create-only, and
 * {@link writeAtFreePath} goes on to the next name when another writer (a save
 * to that very path) got there first. Every writer that
 * picks a free name for a new blob goes through here: `storeMountFile`'s
 * `unique-suffix` strategy and the album saves (`lib/photos/album-picture.ts`).
 *
 * One set per process, since the routes and the bridges may each hold a
 * bundle copy of this module.
 *
 * @module mount-index/unique-path-reservation
 */

import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { resolveUniqueRelativePath } from '@/lib/file-storage/bridge-path-helpers';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { PathTaken } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { assertRoomInStore } from './folder-paths';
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
 *
 * @throws DatabaseStoreError `PATH_TAKEN` below a file of a database store, where
 *   no name is free
 */
export async function reserveUniquePath(mountPointId: string, desired: string): Promise<PathReservation> {
  const isReserved = (candidate: string) => reservedPaths.has(reservationKey(mountPointId, candidate));
  const folder = path.posix.dirname(desired);
  if (folder !== '.') await assertRoomInStore(mountPointId, folder, 'folder');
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

/**
 * Run a create-only `write` at a free path, and at the next one when it answers
 * that something took the path in the meantime. A name that turned out to be
 * taken stays claimed until the end, so that each try is offered another. The
 * claims are given up once the file is there or the write has failed.
 *
 * `write` must make the check with the write (`createOnly` on
 * `linkBlobContent` or `writeDatabaseDocument`).
 */
export async function writeAtFreePath<T extends object>(
  reserve: () => Promise<PathReservation>,
  write: (relativePath: string) => Promise<T | PathTaken>,
): Promise<T> {
  const claimed: PathReservation[] = [];
  try {
    for (;;) {
      const reservation = await reserve();
      claimed.push(reservation);
      const written = await write(reservation.relativePath);
      if (!('pathTaken' in written)) return written;
      logger.debug('A file arrived at the free path first; taking the next one', { relativePath: reservation.relativePath });
    }
  } finally {
    for (const reservation of claimed) reservation.release();
  }
}
