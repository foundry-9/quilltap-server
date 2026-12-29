/**
 * Chats API v1 - Title Actions
 *
 * Handles regenerate-title action
 */

import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import { getCheapLLMProvider } from '@/lib/llm/cheap-llm';
import { titleChat, titleHelpChat, extractRoomConversation } from '@/lib/memory/cheap-llm-tasks';
import type { RequestContext } from '@/lib/api/middleware';
import { isHelpLikeChatType, type ChatMetadata } from '@/lib/schemas/types';
import { applyAutoTitle } from '@/lib/chat/auto-title';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { getInstanceSettings } from '@/lib/instance-settings';
import { toError } from '@/lib/error-utils';

/**
 * Regenerate a chat's title using LLM
 */
export async function handleRegenerateTitle(
  chatId: string,
  chat: ChatMetadata,
  { user, repos }: RequestContext
): Promise<ApiResponse> {
  try {

    const chatSettings = await getInstanceSettings({ require: ['cheapLLMSettings'] });
    if (!chatSettings?.cheapLLMSettings) {
      return badRequest('Cheap LLM settings not configured');
    }

    const availableProfiles = await repos.connections.findAll();
    if (availableProfiles.length === 0) {
      return badRequest('No connection profiles available');
    }

    const characterParticipant = chat.participants.find((p) => p.type === 'CHARACTER');
    let connectionProfile = availableProfiles[0];

    if (characterParticipant?.connectionProfileId) {
      const participantProfile = availableProfiles.find((p) => p.id === characterParticipant.connectionProfileId);
      if (participantProfile) {
        connectionProfile = participantProfile;
      }
    }

    const cheapLLM = getCheapLLMProvider(
      connectionProfile,
      {
        strategy: chatSettings.cheapLLMSettings.strategy,
        userDefinedProfileId: chatSettings.cheapLLMSettings.userDefinedProfileId ?? undefined,
        defaultCheapProfileId: chatSettings.cheapLLMSettings.defaultCheapProfileId ?? undefined,
        fallbackToLocal: chatSettings.cheapLLMSettings.fallbackToLocal,
      },
      availableProfiles
    );

    if (!cheapLLM) {
      return badRequest('No cheap LLM available for title generation');
    }

    const allMessages = await repos.chats.getMessages(chatId);
    // Everyone sees the title, so it is made from what the whole room heard: no whispers.
    const conversationMessages = extractRoomConversation(allMessages);

    if (conversationMessages.length === 0) {
      logger.debug('[Chats v1] Nothing the whole room heard to title from', { chatId, rows: allMessages.length });
      return badRequest('No messages in chat to generate title from');
    }

    // Label the transcript by speaker, never by role.
    const speakerNames = await loadSpeakerNames(chat);
    logger.debug('[Chats v1] Regenerating title', {
      chatId,
      lines: conversationMessages.length,
      namedSeats: speakerNames.size,
    });

    const result = isHelpLikeChatType(chat.chatType)
      ? await titleHelpChat(conversationMessages, undefined, cheapLLM, user.id, chatId, speakerNames)
      : await titleChat(conversationMessages, undefined, cheapLLM, user.id, chatId, speakerNames);

    if (!result.success || !result.result) {
      logger.error('[Chats v1] Title generation failed', { chatId, error: result.error });
      return serverError(result.error || 'Failed to generate title');
    }

    const newTitle = result.result;

    // Through the chokepoint so a changed title also cues the Lantern (bug 163).
    const outcome = await applyAutoTitle({
      userId: user.id,
      chatId,
      title: newTitle,
      chatSettings,
      clearManualRename: true,
      source: 'regenerate',
    });

    if (outcome === 'missing') return notFound('Chat');

    logger.info('[Chats v1] Title regenerated', { chatId, newTitle, outcome });

    return Response.json({ success: true, title: newTitle });
  } catch (error) {
    logger.error('[Chats v1] Error regenerating title', { chatId }, toError(error));
    return serverError('Failed to regenerate title');
  }
}
