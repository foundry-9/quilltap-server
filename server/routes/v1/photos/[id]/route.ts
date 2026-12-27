/**
 * User Photo Gallery API v1 - Item Endpoint
 *
 * GET    /api/v1/photos/[id]   Get a single gallery entry (with link summary)
 * DELETE /api/v1/photos/[id]   Remove a gallery entry through `deleteStoredFile` (one in use needs `dissociate=true`)
 *
 * `id` is a `doc_mount_file_links.id` (the `linkId` returned by POST /photos
 * or GET /photos).
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { successResponse, notFound, badRequest, serverError } from '@/lib/api/responses';
import {
  getUserGalleryEntry,
  removeFromUserGallery,
} from '@/lib/photos/user-gallery-service';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';

export const GET = createContextParamsHandler<{ id: string }>(
  async (_req, { repos }, { id }) => {
    try {
      if (!id) return badRequest('Missing gallery entry id');

      const entry = await getUserGalleryEntry(id, repos);
      if (!entry) return notFound('Gallery entry');

      return successResponse(entry);
    } catch (error) {
      logger.error('[Photos v1] Error getting gallery entry', toError(error));
      return serverError('Failed to get gallery entry');
    }
  }
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
// A photo in use is refused (`FILE_HAS_ASSOCIATIONS`) unless `dissociate=true`.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req, { user, repos }, { id }) => {
    try {
      if (!id) return badRequest('Missing gallery entry id');

      const result = await removeFromUserGallery({ linkId: id, dissociate: new URL(req.url).searchParams.get('dissociate') === 'true', watchRemoval: closingOpenDocuments(repos), userId: user.id, repos });
      if (result.inUse) return fileInUseResponse(result.inUse);
      if (!result.deleted) return notFound('Gallery entry');

      return successResponse({ deleted: true, fileGC: result.fileGC });
    } catch (error) {
      const refused = storeRefusalResponse(error, 'delete gallery entry', { linkId: id });
      if (refused) return refused;
      const message = publicErrorMessage(error, 'Failed to delete gallery entry');
      if (message.includes('not in the user gallery') || message.includes('not a gallery entry')) {
        return badRequest(message);
      }
      logger.error('[Photos v1] Error deleting gallery entry', { userId: user.id }, toError(error));
      return serverError(publicErrorMessage(error, 'Failed to delete gallery entry'));
    }
  }
);
