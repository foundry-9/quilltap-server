/**
 * Individual Character System Prompt API v1
 *
 * GET /api/v1/characters/[id]/prompts/[promptId] - Get a specific system prompt
 * PUT /api/v1/characters/[id]/prompts/[promptId] - Update a system prompt
 * DELETE /api/v1/characters/[id]/prompts/[promptId] - Delete a system prompt
 */

import { updatePromptSchema } from '@/lib/api/contract/schemas/characters';
import { createContextParamsHandler, exists } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { CharacterArchivedError } from '@/lib/characters/archive-guard';
import { notFound, storeWriteErrorResponse, serverError, successResponse } from '@/lib/api/responses';
import type { CharacterPromptResponse } from '@/lib/api/contract/responses/characters';
import { toError } from '@/lib/error-utils';

// GET /api/v1/characters/[id]/prompts/[promptId]
export const GET = createContextParamsHandler<{ id: string; promptId: string }>(
  async (request, { repos }, { id: characterId, promptId }) => {
    try {const character = await repos.characters.findById(characterId);

      if (!exists(character)) {
        return notFound('Character');
      }

      const prompt = character.systemPrompts?.find((p) => p.id === promptId);

      if (!prompt) {
        logger.warn('[Characters v1] System prompt not found on character', {
          characterId,
          promptId,
        });
        return notFound('Prompt');
      }return successResponse({ prompt });
    } catch (error) {
      logger.error('[Characters v1] Error fetching character system prompt', { characterId, promptId }, toError(error));
      return serverError('Failed to fetch character prompt');
    }
  }
);

// PUT /api/v1/characters/[id]/prompts/[promptId]
export const PUT = createContextParamsHandler<{ id: string; promptId: string }>(
  async (request, { repos }, { id: characterId, promptId }) => {
    const body = await request.json();
    const validated = updatePromptSchema.parse(body);// Verify character exists and belongs to user
    const character = await repos.characters.findById(characterId);

    if (!exists(character)) {
      return notFound('Character');
    }

    // Verify prompt exists
    const existingPrompt = character.systemPrompts?.find((p) => p.id === promptId);
    if (!existingPrompt) {
      logger.warn('[Characters v1] System prompt not found for update', {
        characterId,
        promptId,
      });
      return notFound('Prompt');
    }

    const updates: Record<string, unknown> = {};
    if (validated.name !== undefined) updates.name = validated.name;
    if (validated.content !== undefined) updates.content = validated.content;
    if (validated.isDefault !== undefined) updates.isDefault = validated.isDefault;

    const prompt = await repos.characters.updateSystemPrompt(characterId, promptId, updates);

    if (!prompt) {
      logger.error('[Characters v1] Failed to update system prompt', {
        characterId,
        promptId,
      });
      return serverError('Failed to update system prompt');
    }

    logger.info('[Characters v1] Character system prompt updated', {
      characterId,
      promptId,
      updatedFields: Object.keys(updates),
    });

    publishRealtime('characters', characterId);
    return successResponse<CharacterPromptResponse>({ prompt });
  }
);

// DELETE /api/v1/characters/[id]/prompts/[promptId]
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string; promptId: string }>(
  async (request, { repos }, { id: characterId, promptId }) => {
    try {// Verify character exists and belongs to user
      const character = await repos.characters.findById(characterId);

      if (!exists(character)) {
        return notFound('Character');
      }

      // Verify prompt exists
      const existingPrompt = character.systemPrompts?.find((p) => p.id === promptId);
      if (!existingPrompt) {
        logger.warn('[Characters v1] System prompt not found for deletion', {
          characterId,
          promptId,
        });
        return notFound('Prompt');
      }

      const deleted = await repos.characters.deleteSystemPrompt(characterId, promptId);

      if (!deleted) {
        logger.error('[Characters v1] Failed to delete system prompt', {
          characterId,
          promptId,
        });
        return serverError('Failed to delete system prompt');
      }

      logger.info('[Characters v1] Character system prompt deleted', {
        characterId,
        promptId,
      });

      publishRealtime('characters', characterId);
      return successResponse({ success: true });
    } catch (error) {
      if (error instanceof CharacterArchivedError) throw error;
      const noRoom = storeWriteErrorResponse(error);
      if (noRoom) return noRoom;
      logger.error('[Characters v1] Error deleting character system prompt', { characterId, promptId }, toError(error));
      return serverError('Failed to delete character prompt');
    }
  }
);
