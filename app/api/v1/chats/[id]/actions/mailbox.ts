/**
 * Chats API v1 - Mailbox List Action (The Post Office)
 *
 * Lists the letters in a chat-participant character's `Mail/` folder, for the
 * Compose Mail modal's "In reply to" dropdown. The operator may only inspect a
 * mailbox for a character they actually play in THIS chat — nothing else.
 *
 * GET /api/v1/chats/[id]?action=mailbox&characterId=…
 */

import { requestUrl } from '@/lib/api/request-url';
import { badRequest, notFound, forbidden, successResponse, type ApiResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { listMailbox } from '@/lib/post-office/mailbox';
import { findOperatorPlayedParticipant } from '../participant-auth';
import type { RequestContext } from '@/lib/api/middleware';

export async function handleGetMailbox(
  req: Request,
  chatId: string,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const characterId = requestUrl(req).searchParams.get('characterId');
  if (!characterId) {
    return badRequest('characterId is required');
  }

  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // Authorize: only a character the operator plays in this chat.
  const participant = findOperatorPlayedParticipant(chat, characterId);
  if (!participant) {
    return forbidden('You may only inspect the mailbox of a character you are playing in this scene.');
  }

  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    return notFound('Character');
  }
  if (character.archivedAt) {
    return badRequest('That character is archived; rehydrate it to continue.');
  }

  // A read never provisions: a character with no vault yet has no letters.
  const mountPointId = character.characterDocumentMountPointId ?? null;
  if (!mountPointId) {
    logger.debug('[Chats v1] Mailbox read for a character with no vault; no letters', { chatId, characterId });
    return successResponse({ letters: [] });
  }
  const letters = await listMailbox(mountPointId);

  return successResponse({
    letters: letters.map((l) => ({ path: l.path, from: l.from, sentAt: l.sentAt })),
  });
}
