/**
 * Character photo gallery API v1 — Item endpoint
 *
 * DELETE /api/v1/characters/[id]/photos/[linkId]
 *   Remove a photo from the character's gallery (the vault `photos/` folder).
 *
 * `[linkId]` is the `doc_mount_file_links.id` returned by `GET/POST
 * /api/v1/characters/[id]/photos`. The photo goes through `deleteStoredFile`:
 * one in use (the character's `defaultImageId`, an `avatarOverrides` entry,
 * an attachment) is refused with `FILE_HAS_ASSOCIATIONS` unless
 * `dissociate=true`, which clears those pointers first.
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { successResponse, badRequest, notFound, serverError } from '@/lib/api/responses';
import type { CharacterPhotoRemovedResponse } from '@/lib/api/contract/responses/characters';
import { removeFromCharacterGallery } from '@/lib/photos/character-gallery-service';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string; linkId: string }>(
  async (req, { repos }, { id, linkId }) => {
    try {
      if (!id) return badRequest('Missing character id');
      if (!linkId) return badRequest('Missing photo link id');

      const result = await removeFromCharacterGallery({
        characterId: id,
        linkId,
        dissociate: new URL(req.url).searchParams.get('dissociate') === 'true',
        watchRemoval: closingOpenDocuments(repos),
        repos,
      });
      if (result.inUse) return fileInUseResponse(result.inUse);
      if (!result.deleted) return notFound('Gallery entry');

      return successResponse<CharacterPhotoRemovedResponse>({ deleted: true, fileGC: result.fileGC });
    } catch (error) {
      const refused = storeRefusalResponse(error, 'delete photo', { characterId: id, linkId });
      if (refused) return refused;
      const message = publicErrorMessage(error, 'Failed to delete photo');
      if (message.startsWith('Character not found')) {
        return notFound('Character');
      }
      logger.error('[Characters/Photos v1] Error deleting photo', { characterId: id, linkId }, toError(error));
      return serverError(publicErrorMessage(error, 'Failed to delete photo'));
    }
  }
);
