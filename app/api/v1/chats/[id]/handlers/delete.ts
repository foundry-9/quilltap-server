/**
 * Chats API v1 - DELETE Handler
 *
 * DELETE /api/v1/chats/[id] - Delete a chat
 * DELETE /api/v1/chats/[id]?action=reset-state - Reset chat state to empty
 * DELETE /api/v1/chats/[id]?action=stop-impersonate - Stop impersonating a participant
 */

import { NextRequest, NextResponse } from 'next/server';
import { handleRemoveSceneClose } from '@/lib/scene-close/routes/scene-close-actions';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { notFound, serverError, successResponse } from '@/lib/api/responses';
import { handleResetState, handleStopImpersonate } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { cancelHeldAvatarRefreshes } from '@/lib/background-jobs/queue-service';
import { API } from '@/lib/api/contract';
import { toError } from '@/lib/error-utils';

/**
 * DELETE handler for removing a chat
 */
export async function handleDelete(
  req: NextRequest,
  ctx: RequestContext,
  chatId: string
): Promise<NextResponse> {
  const { repos } = ctx;

  // The fallback deletes the whole chat, so an unknown action must be a 400
  // rather than falling through to it — `dispatchAction` guarantees that.
  return dispatchAction(
    req,
    API['/api/v1/chats/[id]'].DELETE,
    {
      'reset-state': () => handleResetState(chatId, ctx),
      'scene-close': () => handleRemoveSceneClose(req, chatId),
      // DELETE is the semantically correct verb (the client already sends
      // DELETE); the handler needs the chat, so fetch it.
      'stop-impersonate': async () => {
        const chat = await repos.chats.findById(chatId);
        if (!chat) {
          return notFound('Chat');
        }
        return handleStopImpersonate(req, chatId, chat, ctx);
      },
    },
    () => handleDeleteChat(chatId, ctx)
  );
}

async function handleDeleteChat(chatId: string, { repos }: RequestContext): Promise<NextResponse> {
  try {
    const existingChat = await repos.chats.findById(chatId);
    if (!existingChat) {
      return notFound('Chat');
    }

    await repos.chats.delete(chatId);
    // A held avatar refresh waits for a turn this chat will never take.
    await cancelHeldAvatarRefreshes(chatId);

    logger.info('[Chats v1] Chat deleted', { chatId });

    return successResponse({ success: true });
  } catch (error) {
    logger.error('[Chats v1] Error deleting chat', { chatId }, toError(error));
    return serverError('Failed to delete chat');
  }
}
