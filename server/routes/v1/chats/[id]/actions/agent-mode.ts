/**
 * Chats API v1 - Agent Mode Actions
 *
 * Handles toggle-agent-mode action
 */

import { toggleAgentModeSchema } from '@/lib/api/contract/schemas/chats';
import { logger } from '@/lib/logger';
import { notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import { resolveAgentModeSetting } from '@/lib/services/chat-message/agent-mode-resolver.service';
import type { RequestContext } from '@/lib/api/middleware';
import { loadChatLadderContext } from '@/lib/settings/chat-ladder-context';

/**
 * Toggle agent mode for a chat
 *
 * @param req - The request object containing optional { enabled: boolean | null }
 * @param chatId - The ID of the chat
 * @param context - The authenticated context with user and repos
 */
export async function handleToggleAgentMode(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validatedData = toggleAgentModeSchema.parse(body);

  // Fetch the chat to verify it exists and user has access
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // The rungs below the chat's own, with the first character seat as the
  // character rung. Only the answer needs them, so they are read before the
  // change: a failed read then never reports a saved change as failed.
  const characterParticipant = chat.participants.find(
    (p) => p.type === 'CHARACTER' && p.characterId
  );
  const ladder = await loadChatLadderContext({
    repos,
    chat,
    characterId: characterParticipant?.characterId ?? null,
  });

  // Update the chat with new agent mode setting
  const enabled = validatedData.enabled;
  const updatedChat = await repos.chats.update(chatId, {
    agentModeEnabled: enabled,
  });

  if (!updatedChat) {
    return notFound('Chat');
  }

  const resolved = resolveAgentModeSetting(updatedChat, ladder.project, ladder.character, ladder.instance);

  logger.info('[Chats v1] Agent mode toggled', {
    chatId,
    agentModeEnabled: enabled,
    resolvedAgentModeEnabled: resolved.enabled,
    agentModeSource: resolved.enabledSource,
    chatTitle: updatedChat.title,
  });

  return successResponse({
    agentModeEnabled: updatedChat.agentModeEnabled,
    resolvedAgentModeEnabled: resolved.enabled,
    agentModeSource: resolved.enabledSource,
    message: enabled === null ? 'Agent mode set to inherit' : enabled ? 'Agent mode enabled' : 'Agent mode disabled',
  });
}
