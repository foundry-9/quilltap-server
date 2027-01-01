/**
 * Where a file of a folder-backed store is on disk: the one way a store path
 * becomes an absolute one. A leaf module, so both `file-ops.ts` and what it
 * imports can use it.
 *
 * @module mount-index/resolve-fs-absolute
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { locateEntry, PathOutsideBaseError, resolveInsideSync } from '@/lib/paths/resolve-inside';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { assertBasePathAvailable, BasePathUnavailableError } from './base-path-availability';
import { assertStoreMayBeRead } from './capabilities';
import { FileOpError } from './file-op-error';

const logger = createServiceLogger('MountIndex:ResolveFsAbsolute');

/**
 * Refuse a change to a folder-backed store whose own folder is not there (an
 * unplugged drive, an unshared host path). Every path in it reads as missing
 * then: a write would build the missing tree, and a delete or a move would take
 * a file or folder that is still on the drive for one that is gone, and drop or
 * re-file its index entries. Asked before anything is read or changed.
 *
 * @param refusal what is refused, as the log says it, for a caller that changes nothing
 * @throws FileOpError('CONFLICT') when the store's folder cannot be reached
 */
export async function assertStoreFolderReachable(
  mp: Pick<DocMountPoint, 'id' | 'basePath'>,
  relativePath: string,
  refusal = 'Refusing to change a store whose folder cannot be reached',
): Promise<void> {
  try {
    await assertBasePathAvailable(mp.basePath);
  } catch (err) {
    if (!(err instanceof BasePathUnavailableError)) throw err;
    logger.warn(refusal, {
      mountPointId: mp.id,
      relativePath,
      reason: err.reason,
    });
    throw new FileOpError(err.message, 'CONFLICT');
  }
}

/**
 * The absolute path of a file in a folder-backed store.
 *
 * Containment is checked on the symlink-resolved path as well as the lexical
 * one, so a link inside the mount cannot carry a read or write to a location
 * outside it. The lexical path is returned so stored link paths keep the
 * mount's own spelling of its base.
 *
 * For a read or an in-place write, which follow a link. An operation on the
 * directory entry itself takes {@link resolveFsEntry}.
 *
 * A store that is out of sight has no path to give (`assertStoreMayBeRead`): its
 * bytes would be read through it.
 *
 * @throws FileOpError('INVALID_PATH') when the store has no folder, the path
 *   leaves it, or its symbolic links go round in a circle
 * @throws StoreOutOfSightError ('CONFLICT') when the store may not be read
 */
export function resolveFsAbsolute(mp: DocMountPoint, relativePath: string): string {
  assertStoreMayBeRead(mp);
  if (!mp.basePath) {
    throw new FileOpError(
      `Filesystem mount has no basePath configured: ${mp.id}`,
      'INVALID_PATH'
    );
  }
  try {
    return resolveInsideSync(mp.basePath, relativePath, { realpath: true });
  } catch (err) {
    if (err instanceof PathOutsideBaseError) {
      logger.warn('Refusing mount path outside its base', {
        mountPointId: mp.id,
        relativePath,
        reason: err.reason,
      });
      throw new FileOpError(
        `Path escapes mount boundary: ${relativePath}`,
        'INVALID_PATH'
      );
    }
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') {
      logger.debug('Refusing a mount path whose links go round in a circle', { mountPointId: mp.id, relativePath });
      throw new FileOpError(`Path goes round in a circle of symbolic links: ${relativePath}`, 'INVALID_PATH');
    }
    throw err;
  }
}

/**
 * {@link resolveFsAbsolute} for an operation on the directory entry itself:
 * one that makes, removes, renames, hard-links or replaces what is at the path
 * instead of reading or writing through it. The entry has to be in the store as
 * well as what it leads to. A linked folder may leave the store and hold a link
 * that leads back in; a read through that link is fine, but deleting, moving or
 * replacing it would change a folder outside the store.
 *
 * A linked folder that stays inside the store is followed as usual. The path
 * comes back in the store's own spelling.
 *
 * @throws FileOpError('INVALID_PATH') as `resolveFsAbsolute` does, and when the
 *   entry is outside the store
 */
export async function resolveFsEntry(mp: DocMountPoint, relativePath: string): Promise<string> {
  const absolutePath = resolveFsAbsolute(mp, relativePath);
  const { inside } = await locateEntry(mp.basePath, absolutePath);
  if (!inside) {
    logger.warn('Refusing to change a directory entry outside its store', { mountPointId: mp.id, relativePath });
    throw new FileOpError(
      `${relativePath} is a symbolic link in a folder outside the store, so it cannot be moved, replaced or deleted from here.`,
      'INVALID_PATH'
    );
  }
  logger.debug('Resolved a directory entry inside its store', { mountPointId: mp.id, relativePath });
  return absolutePath;
}
