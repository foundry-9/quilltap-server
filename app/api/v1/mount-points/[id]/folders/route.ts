/**
 * Mount Points API v1 - Folders Endpoint
 *
 * POST /api/v1/mount-points/[id]/folders - Create a folder inside a mount point
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createContextParamsHandler } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, notFound, successResponse } from '@/lib/api/responses';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { createDatabaseFolder } from '@/lib/mount-index/database-store';
import { createFilesystemFolder } from '@/lib/mount-index/scanner';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { BasePathUnavailableError } from '@/lib/mount-index/base-path-availability';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { isSafeRelativePath, normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { guardStoreWrite } from '@/lib/mount-index/store-write-guard';

const createFolderSchema = z.object({
  path: z.string().min(1).max(1024),
});

// No actions on POST: an unknown `?action=` is a 400 and creates nothing.
export const POST = createContextParamsHandler<{ id: string }>(
  async (req: NextRequest, { user, repos }: RequestContext, { id }) => dispatchAction(req, {}, async () => {
    try {
      const body = await req.json().catch(() => ({}));
      const parsed = createFolderSchema.safeParse(body);
      if (!parsed.success) {
        return badRequest('Folder path is required');
      }

      let rel: string;
      try {
        rel = normaliseRelativePath(parsed.data.path);
      } catch (err) {
        if (err instanceof FileOpError) return badRequest('Folder path contains invalid characters or segments');
        throw err;
      }
      if (!isSafeRelativePath(rel)) {
        return badRequest('Folder path contains invalid characters or segments');
      }

      const mountPoint = await repos.docMountPoints.findById(id);
      if (!mountPoint) {
        return notFound('Mount point');
      }
      // A store that is disabled or being converted takes no new folder: a
      // 409 naming the store and the reason (through the catch below).
      guardStoreWrite(mountPoint, 'createFolder', { door: 'folders.POST', relativePath: rel });

      if (mountPoint.mountType === 'database') {
        const result = await createDatabaseFolder(id, rel);
        logger.info('[Mount Points v1] Database folder created', {
          mountPointId: id,
          path: result.path,
          userId: user.id,
        });
        publishMountChange(id);
        return successResponse({ path: result.path });
      }

      const baseDir = mountPoint.basePath;
      if (!baseDir) {
        return badRequest('Mount point has no base path configured');
      }

      try {
        await createFilesystemFolder(baseDir, id, rel);
      } catch (folderErr) {
        if (folderErr instanceof BasePathUnavailableError) {
          // The store's own root is unreachable, so this is a configuration
          // problem rather than a bad request or a server fault. Hand back the
          // diagnosis — it names the remedy, which a bare 500 never could.
          logger.warn('[Mount Points v1] Folder creation refused — base path unavailable', {
            mountPointId: id,
            basePath: baseDir,
            reason: folderErr.reason,
            containerized: folderErr.containerized,
            userId: user.id,
          });
          return errorResponse(folderErr.message, 409);
        }
        if (folderErr instanceof Error && folderErr.message.includes('escapes')) {
          return badRequest('Folder path escapes mount point boundary');
        }
        throw folderErr;
      }

      logger.info('[Mount Points v1] Filesystem folder created', {
        mountPointId: id,
        path: rel,
        userId: user.id,
      });

      publishMountChange(id);
      return successResponse({ path: rel });
    } catch (error) {
      // A FileOpError / DatabaseStoreError keeps its own status (a refused
      // store is a 409); anything else is logged and answered as a 500.
      return fileOpFailure(error, 'create folder', { mountPointId: id });
    }
  })
);
