/**
 * The folders this process works in, told to `lib/public-error-text.ts` so
 * that no answer names a path under one. The rule itself reads no path (it is
 * bundled for the browser); this module does it for the server and for the
 * job child, each of which calls {@link registerInstanceDiskRoots} once at its
 * start. A folder-backed store's folder is added when its row is read or
 * written (`DocMountPointsRepository`), which happens in both processes.
 */

import fs from 'node:fs';
import os from 'node:os';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getBaseDataDir } from '@/lib/paths';
import { registerDiskRoots } from '@/lib/public-error-text';

/** Add where each folder really is, once known. Never waited for: a store may be on a share that is slow or gone. */
function registerRealPaths(roots: readonly string[]): void {
  for (const root of roots) {
    fs.promises.realpath(root).then(
      (real) => {
        registerDiskRoots([real]);
      },
      (error: unknown) => {
        logger.debug('A folder could not be followed to its real path', { context: 'disk-roots', root, error: getErrorMessage(error) });
      },
    );
  }
}

/** The instance's folder (and the host's name for it in a container), the home, temporary and working folders. */
export function registerInstanceDiskRoots(): void {
  const added = registerDiskRoots([
    getBaseDataDir(),
    process.env.QUILLTAP_HOST_DATA_DIR,
    os.homedir(),
    os.tmpdir(),
    process.cwd(),
  ]);
  registerRealPaths(added);
  logger.debug('Registered the folders no answer names', { context: 'disk-roots', count: added.length });
}

/** One store's folder, if it has one and it is new. */
export function registerStoreDiskRoot(basePath: string | null | undefined): void {
  const added = registerDiskRoots([basePath]);
  if (added.length > 0) registerRealPaths(added);
}
