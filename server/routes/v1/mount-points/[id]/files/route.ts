/**
 * Mount Points API v1 - Mount Point Files Endpoint
 *
 * GET /api/v1/mount-points/[id]/files - List indexed files for a mount point
 *
 * `{ files, folders, albumFolder }`: every file as a browser row
 * (`DocMountBrowserEntry` — no extracted text, plus its hard-link group and how
 * many locations share its content), every folder path (empty ones included),
 * and the folder the store's album is filed in when its `photos` folder is a
 * symbolic link (null when it is not), since files and folders are listed where
 * they really are (#1150).
 *
 * Of a store that is out of sight (`storeMayBeRead`) this is what the index holds:
 * its folder is not looked at.
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { notFound, serverError } from '@/lib/api/responses';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { listFilesystemFolders } from '@/lib/mount-index/scanner';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { toError } from '@/lib/error-utils';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }: RequestContext, { id }) => {
    try {

      const mountPoint = await repos.docMountPoints.findById(id);

      if (!mountPoint) {
        return notFound('Mount point');
      }

      const mayLook = storeMayBeRead(mountPoint);
      const [files, folderRows, albumFolder] = await Promise.all([
        repos.docMountFileLinks.listForBrowser(id),
        repos.docMountFolders.findByMountPointId(id),
        mayLook ? linkedAlbumFolder(mountPoint) : null,
      ]);

      // Database-backed mounts: folders live in `doc_mount_folders`.
      // Filesystem/obsidian mounts: enumerate directories on disk so empty
      // folders are visible too.
      const folderSet = new Set<string>();
      for (const row of folderRows) {
        if (typeof row.path === 'string' && row.path.length > 0) {
          folderSet.add(row.path);
        }
      }

      if (mayLook && mountPoint.mountType !== 'database' && mountPoint.basePath) {
        const fsFolders = await listFilesystemFolders(
          mountPoint.basePath,
          mountPoint.excludePatterns ?? []
        );
        for (const f of fsFolders) folderSet.add(f);
      }

      const folders = Array.from(folderSet);
      logger.debug('[Mount Points v1] Listed files for browser', {
        mountPointId: id,
        files: files.length,
        folders: folders.length,
        albumFolder,
        folderLookedAt: mayLook,
      });

      return Response.json({ files, folders, albumFolder });
    } catch (error) {
      logger.error('[Mount Points v1] Error listing files for mount point', { mountPointId: id }, toError(error));
      return serverError('Failed to list files for mount point');
    }
  }
);
