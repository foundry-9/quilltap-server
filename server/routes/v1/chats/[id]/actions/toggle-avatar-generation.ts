/**
 * Chats API v1 - Toggle Avatar Generation Action
 *
 * POST /api/v1/chats/[id]?action=toggle-avatar-generation
 * Sets avatarGenerationEnabled on the chat to `enabled`, or turns it over when
 * none is given. When it goes ON, enqueues avatar generation for every
 * LLM-controlled character present in the chat.
 */

import { logger } from '@/lib/logger';
import { serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { enqueueCharacterAvatarGeneration } from '@/lib/background-jobs/queue-service';
import { resolveAvatarImageProfile } from '@/lib/image-gen/profile-resolution';
import type { RequestContext } from '@/lib/api/middleware';
import { toggleAvatarGenerationSchema } from '@/lib/api/contract/schemas/chats';
import { readJsonBody } from '@/lib/api/request-body';
import { isParticipantPresent } from '@/lib/schemas/types';
import { getErrorMessage, toError } from '@/lib/error-utils';

/**
 * Toggle avatar generation for a chat.
 *
 * With `enabled` in the body the switch ends at that value, and a request for
 * what it already is changes nothing and draws nobody: a repeat after a lost
 * answer, or a second window, does not undo the first. Without it the stored
 * value is turned over.
 *
 * When the switch goes ON, enqueues an avatar job for every LLM-controlled
 * character present in the chat. One who has left, or is absent, is not drawn.
 */
export async function handleToggleAvatarGeneration(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const { enabled } = toggleAvatarGenerationSchema.parse(await readJsonBody(req, {}));

  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      // Should not happen — caller already verified ownership
      return serverError('Chat not found');
    }

    const current = !!chat.avatarGenerationEnabled;
    if (enabled === current) {
      logger.debug('[Chats v1] Avatar generation is already as asked', { chatId, enabled, context: 'avatar-generation' });
      return successResponse({ avatarGenerationEnabled: current });
    }
    const newValue = enabled ?? !current;

    const updatedChat = await repos.chats.update(chatId, {
      avatarGenerationEnabled: newValue,
    });

    if (!updatedChat) {
      return serverError('Failed to update chat');
    }

    logger.info('[Chats v1] Avatar generation toggled', {
      chatId,
      avatarGenerationEnabled: newValue,
      context: 'avatar-generation',
    });

    // When toggling ON, generate initial avatars for the LLM-controlled characters present
    if (newValue) {
      try {
        // Chat-level first, then the user's default, each checked for an API key.
        const imageProfileId =
          (await resolveAvatarImageProfile(repos, { chat }))?.id ?? null;

        if (!imageProfileId) {
          logger.debug('[Chats v1] No usable image profile; skipping initial avatar generation', {
            chatId,
            context: 'avatar-generation',
          });
        } else {
          const llmCharacterParticipants = (updatedChat.participants || []).filter(
            (p) => p.type === 'CHARACTER' && p.characterId && p.controlledBy !== 'user' && isParticipantPresent(p.status)
          );
          logger.debug('[Chats v1] Drawing the characters present', {
            chatId,
            seats: updatedChat.participants?.length ?? 0,
            drawn: llmCharacterParticipants.length,
            context: 'avatar-generation',
          });

          for (const participant of llmCharacterParticipants) {
            try {
              await enqueueCharacterAvatarGeneration({
                chatId,
                characterId: participant.characterId!,
                imageProfileId,
              });
            } catch (charError) {
              logger.warn('[Chats v1] Failed to enqueue avatar generation for character', {
                chatId,
                characterId: participant.characterId,
                error: getErrorMessage(charError),
                context: 'avatar-generation',
              });
            }
          }
        }
      } catch (genError) {
        // Non-fatal — toggle succeeded, generation is best-effort
        logger.warn('[Chats v1] Failed to enqueue initial avatar generation after toggle-on', {
          chatId,
          error: getErrorMessage(genError),
          context: 'avatar-generation',
        });
      }
    }

    return successResponse({ avatarGenerationEnabled: newValue });
  } catch (error) {
    logger.error('[Chats v1] Error toggling avatar generation', { chatId, context: 'avatar-generation' }, toError(error));
    return serverError('Failed to toggle avatar generation');
  }
}
