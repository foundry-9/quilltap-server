/**
 * Chats API v1 - Merge Conversation Action
 *
 * POST /api/v1/chats/[id]?action=merge-conversation
 *
 * Folds another conversation's characters and summary into THIS chat (the
 * `[id]` chat is the merge target). The inverse of "Continue Elsewhere": rather
 * than forking forward into a new chat, it pulls a source chat's company in at
 * the latest point. Delegates the heavy lifting to `applyChatMerge`.
 */

import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, type ApiResponse } from '@/lib/api/responses';
import { mergeConversationSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata } from '@/lib/schemas/types';
import { applyChatMerge } from '@/lib/chat/apply-chat-merge';
import { getErrorMessage } from '@/lib/error-utils';
import { isReadFailure } from '@/lib/database/repository-errors';
import { isDomainError } from '@/lib/domain-error';
import { readOr } from '@/lib/database/repositories/read-or';

export async function handleMergeConversation(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { user, repos }: RequestContext,
): Promise<ApiResponse> {
  const body = await req.json();
  const { sourceChatId, characterIds, outfitSelections, disguiseSelections } = mergeConversationSchema.parse(body);

  if (sourceChatId === chatId) {
    return badRequest('Cannot merge a conversation into itself');
  }

  // An explicit, empty allowlist means the operator gated everyone out.
  if (characterIds && characterIds.length === 0) {
    return badRequest('Select at least one character to merge in.');
  }

  const sourceChat = await repos.chats.findById(sourceChatId);
  if (!sourceChat) {
    return notFound('Source chat');
  }

  try {
    const mergeResult = await applyChatMerge({
      targetChatId: chatId,
      sourceChatId,
      userId: user.id,
      includeCharacterIds: characterIds,
      outfitSelections,
      disguiseSelections,
      repos,
    });

    if (mergeResult.mergedCharacterIds.length === 0) {
      // No bubbles were posted in this case (applyChatMerge guards on merged
      // count), so it's safe to report this as a no-op without side effects.
      const archived = mergeResult.skippedArchivedCharacterIds.length > 0;
      const present = mergeResult.skippedAlreadyPresentCharacterIds.length > 0;
      const why = !archived ? 'already present' : present ? 'already present or archived' : 'archived';
      return badRequest(`None of the chosen characters could be merged in (${why}).`);
    }

    const refreshed = await readOr(null, () => repos.chats.findById(chatId), 'the answer shows the chat as it was before the merge');
    logger.info('[Chats v1] Conversation merged', {
      chatId,
      sourceChatId,
      mergedCount: mergeResult.mergedCharacterIds.length,
      skippedAlreadyPresentCount: mergeResult.skippedAlreadyPresentCharacterIds.length,
      skippedArchivedCount: mergeResult.skippedArchivedCharacterIds.length,
      notSeatedCount: mergeResult.notSeated.length,
    });

    return Response.json({ success: true, merge: mergeResult, chat: refreshed ?? chat });
  } catch (error) {
    // Nobody came across. `mapRouteError` answers a failed read with a 503, to be
    // tried again, and a disguise that cannot be worn with what it says itself.
    if (isReadFailure(error) || isDomainError(error)) throw error;
    logger.error('[Chats v1] Conversation merge failed', {
      chatId,
      sourceChatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to merge conversation');
  }
}
