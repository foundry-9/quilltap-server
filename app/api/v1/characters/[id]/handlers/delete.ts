/**
 * Characters API v1 - DELETE Handler
 *
 * DELETE /api/v1/characters/[id] - Delete a character (supports cascade)
 */

import { requestUrl } from '@/lib/api/request-url';
import { exists } from '@/lib/api/middleware';
import { executeCascadeDelete } from '@/lib/cascade-delete';
import { logger } from '@/lib/logger';
import { notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';

export async function handleDelete(
  req: Request,
  ctx: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { user, repos } = ctx;

  try {
    // Existence/ownership check only — use the raw row so a character with a
    // broken vault can still be deleted (findById would throw
    // CharacterVaultUnavailableError → 503, trapping the user with an
    // undeletable character).
    const existingCharacter = await repos.characters.findByIdRaw(id);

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

    if (!result.success) {
      return serverError('Failed to delete character');
    }

    logger.info('[Characters v1] Character deleted', {
      characterId: id,
      deletedChats: result.deletedChats,
      deletedImages: result.deletedImages,
      deletedMemories: result.deletedMemories,
    });

    return Response.json({
      success: true,
      deletedChats: result.deletedChats,
      deletedImages: result.deletedImages,
      deletedMemories: result.deletedMemories,
    });
  } catch (error) {
    logger.error('[Characters v1] Error deleting character', { characterId: id }, toError(error));
    return serverError('Failed to delete character');
  }
}
