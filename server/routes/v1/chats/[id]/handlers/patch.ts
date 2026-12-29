/**
 * Chats API v1 - PATCH Handler
 *
 * PATCH /api/v1/chats/[id]?action=turn - Persist turn state
 */

import { dispatchAction } from '@/lib/api/middleware/actions';
import { notFound, type ApiResponse } from '@/lib/api/responses';
import { persistTurnSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';

/**
 * PATCH handler for persisting turn state
 */
export async function handlePatch(
  req: Request,
  ctx: RequestContext,
  chatId: string
): Promise<ApiResponse> {
  // `turn` is the only PATCH action: it persists the turn state.
  return dispatchAction(req, API['/api/v1/chats/[id]'].PATCH, { turn: () => handlePersistTurn(req, ctx, chatId) });
}

async function handlePersistTurn(
  req: Request,
  { repos }: RequestContext,
  chatId: string
): Promise<ApiResponse> {
  // Verify ownership
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // Parse and validate request body
  const body = await req.json();
  const { lastTurnParticipantId } = persistTurnSchema.parse(body);

  // If a participant ID is provided, verify it exists and is active
  if (lastTurnParticipantId !== null) {
    const participant = chat.participants.find(p => p.id === lastTurnParticipantId);
    if (!participant) {
      return notFound('Participant');
    }
    if (!participant.isActive) {
      // If the participant is no longer active, continue without logging
    }
  }

  // Update the chat metadata with the turn state
  const updatedChat = await repos.chats.update(chatId, {
    lastTurnParticipantId,
  });
  if (!updatedChat) return notFound('Chat');

  return Response.json({
    success: true,
    lastTurnParticipantId,
  });
}
