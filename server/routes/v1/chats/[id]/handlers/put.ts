/**
 * Chats API v1 - PUT Handler
 *
 * PUT /api/v1/chats/[id] - Update a chat
 * PUT /api/v1/chats/[id]?action=set-state - Set chat state
 */

import { dispatchAction } from '@/lib/api/middleware/actions';
import { enrichParticipantDetail } from '@/lib/services/chat-enrichment.service';
import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, errorResponse, type ApiResponse } from '@/lib/api/responses';
import { chatUpdateRequestSchema } from '@/lib/api/contract/schemas/chats';
import { processChatUpdates } from '../helpers';
import { isInstalledSearchProvider, UNKNOWN_SEARCH_PROVIDER_MESSAGE } from '@/lib/tools/web-search-provider-name';
import { handleSetState } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { readOr } from '@/lib/database/repositories/read-or';
import type { ChatParticipantBase } from '@/lib/schemas/types';
import { API } from '@/lib/api/contract';

/**
 * PUT handler for updating a chat
 */
export async function handlePut(
  req: Request,
  ctx: RequestContext,
  chatId: string
): Promise<ApiResponse> {
  return dispatchAction(
    req,
    API['/api/v1/chats/[id]'].PUT,
    { 'set-state': () => handleSetState(req, chatId, ctx) },
    () => handleUpdateChat(req, chatId, ctx)
  );
}

/**
 * A seat with its details, for the answer to an update that is saved. A detail
 * that cannot be read is null; the seat and its other details stay.
 */
async function enrichSavedSeat(seat: ChatParticipantBase, repos: RequestContext['repos'], chatId: string) {
  const whole = await readOr(
    null, () => enrichParticipantDetail(seat, repos, chatId), 'the update is saved and its answer goes without a detail of a seat',
  );
  if (whole) return whole;

  // With no reference to follow, this reads nothing and gives the seat's own fields.
  const bare = { ...seat, characterId: '', connectionProfileId: null, imageProfileId: null };
  const only = (reference: Partial<ChatParticipantBase>) => readOr(
    null, () => enrichParticipantDetail({ ...bare, ...reference }, repos, chatId), 'the seat is answered without this detail',
  );
  return {
    ...await enrichParticipantDetail(bare, repos, chatId),
    character: (await only({ characterId: seat.characterId }))?.character ?? null,
    connectionProfile: (await only({ connectionProfileId: seat.connectionProfileId }))?.connectionProfile ?? null,
    imageProfile: (await only({ imageProfileId: seat.imageProfileId }))?.imageProfile ?? null,
  };
}

async function handleUpdateChat(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const existingChat = await repos.chats.findById(chatId);
  if (!existingChat) {
    return notFound('Chat');
  }

  const body = await req.json();
  const validatedData = chatUpdateRequestSchema.parse(body);
  const searchProvider = validatedData.chat?.webSearchProviderName;
  if (searchProvider && !isInstalledSearchProvider(searchProvider)) {
    return badRequest(UNKNOWN_SEARCH_PROVIDER_MESSAGE);
  }

  const result = await processChatUpdates(chatId, existingChat, validatedData, repos);

  if ('error' in result) {
    if (result.status === 404) {
      return errorResponse(result.error, 404);
    } else if (result.status === 400) {
      return badRequest(result.error);
    }
    return serverError(result.error);
  }

  const enrichedParticipants = await Promise.all(
    result.chat.participants.map((p) => enrichSavedSeat(p, repos, chatId))
  );

  logger.info('[Chats v1] Chat updated', { chatId });

  return Response.json({
    chat: { ...result.chat, participants: enrichedParticipants },
  });
}
