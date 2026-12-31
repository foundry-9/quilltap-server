/**
 * Characters API v1 - DELETE Handler
 *
 * DELETE /api/v1/characters/[id] - Delete a character (supports cascade)
 */

import { requestUrl } from '@/lib/api/request-url';
import { exists } from '@/lib/api/middleware';
import { CascadeImagesUncheckedError, executeCascadeDelete } from '@/lib/cascade-delete';
import { logger } from '@/lib/logger';
import { conflict, notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';

export async function handleDelete(
  req: Request,
  ctx: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { user, repos } = ctx;

  try {
    const existingCharacter = await repos.characters.findForDelete(id);

    if (!exists(existingCharacter)) {
      return notFound('Character');
    }

    // Parse cascade options
    const { searchParams } = requestUrl(req);
    const cascadeChats = searchParams.get('cascadeChats') === 'true';
    const cascadeImages = searchParams.get('cascadeImages') === 'true';

    const result = await executeCascadeDelete(id, {
      deleteExclusiveChats: cascadeChats,
      deleteExclusiveImages: cascadeImages,
    });

    // Another delete took the character while this one ran.
    if (!result.success) {
      return notFound('Character');
    }

    logger.info('[Characters v1] Character deleted', {
      characterId: id,
      deletedChats: result.deletedChats,
      deletedImages: result.deletedImages,
      deletedMemories: result.deletedMemories,
      keptImages: result.keptImages,
      imagesUnchecked: result.imagesUnchecked,
    });

    return Response.json({
      success: true,
      deletedChats: result.deletedChats,
      deletedImages: result.deletedImages,
      deletedMemories: result.deletedMemories,
      keptImages: result.keptImages,
      imagesUnchecked: result.imagesUnchecked,
    });
  } catch (error) {
    if (error instanceof CascadeImagesUncheckedError) {
      logger.warn('[Characters v1] Character kept: it cannot be told which images may go with it', { characterId: id, error: error.message });
      return conflict(`Nothing whatever has been deleted, for it cannot be told which pictures may go: ${error.reason}. Leave the pictures unticked, and the character may still depart.`);
    }
    logger.error('[Characters v1] Error deleting character', { characterId: id }, toError(error));
    return serverError('Failed to delete character');
  }
}
