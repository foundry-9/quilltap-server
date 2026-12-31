/**
 * Character avatar rolls API v1 — Item endpoint
 *
 * POST   /api/v1/characters/[id]/avatar-rolls/[fileId]?action=save-to-album
 *   Hard-link the roll's bytes into the character's vault `photos/` folder.
 * POST   /api/v1/characters/[id]/avatar-rolls/[fileId]?action=set-avatar
 *   Copy into the album (if it isn't there yet) and make it the portrait.
 * DELETE /api/v1/characters/[id]/avatar-rolls/[fileId]
 *   Throw the plate away through `deleteStoredFile`: one in use is refused
 *   (`FILE_HAS_ASSOCIATIONS`) unless `dissociate=true`; the chats showing it
 *   are unbound before it goes. An album copy of the same bytes is never a
 *   casualty.
 *
 * `[fileId]` (the segment keeps its old name) is the roll's `linkId` returned
 * by `GET .../avatar-rolls` — its own link id, the id a chat binds when the
 * wardrobe avatar job reuses a cached configuration. Rolls are read from link
 * meta (refactor 4.17, Phase 8), so a `files.id` names no roll here.
 *
 * Backed by `lib/photos/avatar-rolls-service.ts`.
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { withActionDispatch, type ActionHandler } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { successResponse, badRequest, notFound, pathTakenErrorResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import {
  saveAvatarRollToAlbum,
  setAvatarRollAsPortrait,
  deleteAvatarRoll,
} from '@/lib/photos/avatar-rolls-service';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';

type Params = { id: string; fileId: string };

/**
 * Map a service error onto the right status. "Not found" covers both an
 * unknown id and a link that is not one of this character's rolls — the
 * caller has no business telling those apart.
 */
function respondToError(
  error: unknown,
  ctx: RequestContext,
  params: Params,
  fallback: string
): ApiResponse {
  // The middleware answers it, as it does for every write to an archived character.
  if (error instanceof CharacterArchivedError) throw error;
  const message = publicErrorMessage(error, fallback);
  if (message.startsWith('Character not found')) {
    return notFound('Character');
  }
  if (message.startsWith('Avatar roll not found')) {
    return notFound('Avatar roll');
  }
  if (
    message.includes('no linked database-backed vault') ||
    message.includes('not an image') ||
    message.includes('empty bytes') ||
    message.includes('already in')
  ) {
    return badRequest(message);
  }
  const noRoom = pathTakenErrorResponse(error);
  if (noRoom) return noRoom;
  logger.error(
    '[Characters/AvatarRolls v1] Avatar roll action failed',
    { userId: ctx.user.id, characterId: params.id, linkId: params.fileId },
    toError(error)
  );
  return serverError(publicErrorMessage(error, fallback));
}

const handleSaveToAlbum: ActionHandler<Params> = async (_req, ctx, params) => {
  try {
    const result = await saveAvatarRollToAlbum({
      characterId: params.id,
      linkId: params.fileId,
      repos: ctx.repos,
    });
    return successResponse(result);
  } catch (error) {
    return respondToError(error, ctx, params, 'Failed to save the roll to the album');
  }
};

const handleSetAvatar: ActionHandler<Params> = async (_req, ctx, params) => {
  try {
    const result = await setAvatarRollAsPortrait({
      characterId: params.id,
      linkId: params.fileId,
      repos: ctx.repos,
    });
    return successResponse(result);
  } catch (error) {
    return respondToError(error, ctx, params, 'Failed to set the roll as the portrait');
  }
};

export const POST = createContextParamsHandler<Params>(
  withActionDispatch(API['/api/v1/characters/[id]/avatar-rolls/[fileId]'].POST, {
    'save-to-album': handleSaveToAlbum,
    'set-avatar': handleSetAvatar,
  })
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
// The roll goes through `deleteStoredFile`: one in use (a portrait, an
// override, an attachment) is refused with `FILE_HAS_ASSOCIATIONS` unless
// `dissociate=true`.
export const DELETE = createContextParamsHandler<Params>(
  async (req, ctx, { id, fileId }) => {
    try {
      if (!id) return badRequest('Missing character id');
      if (!fileId) return badRequest('Missing avatar roll id');

      const result = await deleteAvatarRoll({
        characterId: id,
        linkId: fileId,
        dissociate: new URL(req.url).searchParams.get('dissociate') === 'true',
        watchRemoval: closingOpenDocuments(ctx.repos),
        repos: ctx.repos,
      });
      if (result.inUse) return fileInUseResponse(result.inUse);
      if (!result.deleted) return notFound('Avatar roll');

      return successResponse(result);
    } catch (error) {
      // The roll's store refused the delete (disabled, being converted).
      const refused = storeRefusalResponse(error, 'delete the avatar roll', { characterId: id, linkId: fileId });
      if (refused) return refused;
      return respondToError(error, ctx, { id, fileId }, 'Failed to delete the avatar roll');
    }
  }
);
