/**
 * Where a file of a folder-backed store is on disk: the one way a store path
 * becomes an absolute one. A leaf module, so both `file-ops.ts` and what it
 * imports can use it.
 *
 * @module mount-index/resolve-fs-absolute
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { PathOutsideBaseError, resolveInsideSync } from '@/lib/paths/resolve-inside';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';

const logger = createServiceLogger('MountIndex:ResolveFsAbsolute');

/**
 * The absolute path of a file in a folder-backed store.
 *
 * Containment is checked on the symlink-resolved path as well as the lexical
 * one, so a link inside the mount cannot carry a read or write to a location
 * outside it. The lexical path is returned so stored link paths keep the
 * mount's own spelling of its base.
 *
 * @throws FileOpError('INVALID_PATH') when the store has no folder, or the
 *   path leaves it
 */
export function resolveFsAbsolute(mp: DocMountPoint, relativePath: string): string {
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
    throw err;
  }
}
