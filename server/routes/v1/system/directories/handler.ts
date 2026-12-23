/**
 * System Directory Browser API v1
 *
 * GET /api/v1/system/directories?path=/some/path
 *   Lists subdirectories of the given path for the directory picker UI.
 *   Returns the resolved path and its immediate subdirectories.
 *
 * GET /api/v1/system/directories
 *   Lists subdirectories of the user's home directory (the instance root under Docker).
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { successResponse, errorResponse, badRequest } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { getBaseDataDir, isDockerEnvironment } from '@/lib/paths';
import { toError } from '@/lib/error-utils';

/** List the subdirectories of `?path=` (default: the home directory, or the instance root in Docker). */
export async function handleListDirectory(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    // In the Docker image the user has no home directory, and the only paths
    // worth picking are under the instance bind (or path-identical store
    // binds), so start there.
    const defaultPath = isDockerEnvironment() ? getBaseDataDir() : os.homedir();
    const requestedPath = searchParams.get('path') || defaultPath;
    logger.debug('[Browse Directory] Listing directory', {
      requestedPath,
      usedDefault: !searchParams.get('path'),
    });

    // Resolve and normalize the path
    const resolvedPath = path.resolve(requestedPath);

    // Verify the path exists and is a directory
    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch {
      return errorResponse(`Path does not exist: ${resolvedPath}`, 400, { typed: [resolvedPath] });
    }

    if (!stat.isDirectory()) {
      return errorResponse(`Path is not a directory: ${resolvedPath}`, 400, { typed: [resolvedPath] });
    }

    // Read directory entries
    let entries;
    try {
      entries = await fs.readdir(resolvedPath, { withFileTypes: true });
    } catch (err) {
      return successResponse({
        path: resolvedPath,
        parent: path.dirname(resolvedPath) !== resolvedPath ? path.dirname(resolvedPath) : null,
        directories: [],
        error: 'Permission denied',
      });
    }

    // Filter to directories only, skip hidden dirs
    const directories = entries
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => ({
        name: entry.name,
        path: path.join(resolvedPath, entry.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const parent = path.dirname(resolvedPath) !== resolvedPath
      ? path.dirname(resolvedPath)
      : null;

    return successResponse({
      path: resolvedPath,
      parent,
      directories,
    });
  } catch (error) {
    logger.error('[Browse Directory] Error browsing directory', {},
      toError(error));
    return errorResponse('Failed to browse directory', 500);
  }
}
