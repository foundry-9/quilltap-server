/**
 * Chats API v1 - Absent-character mentions
 *
 * GET /api/v1/chats/[id]?action=absent-mentions — for each workspace character
 * named in the chat but not in it, the message that first names them, the
 * name as written there, their card, and the URL of their current portrait
 * (`avatarUrl`, via `resolveCharacterAvatar`; null when they have none) for
 * the chat sidebar's Concepts Named card.
 *
 * Drives the Salon's name chips: the first mention gets a chip, and hovering
 * it shows the card — the same particulars the model gets in its referent
 * ledger (`lib/chat/absent-mentions.ts`).
 */

import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { notFound, successResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { findAbsentMentions, presenceOf } from '@/lib/chat/absent-mentions';
import { resolveUserIdentity } from '@/lib/services/chat-message/user-identity-resolver.service';
import { resolveCharacterAvatar } from '@/lib/photos/resolve-character-avatar';
import { buildOutwardCast, ROOM_VIEWER, loadOutwardLedger } from '@/lib/characters/outward';

/** GET ?action=absent-mentions */
export async function handleGetAbsentMentions(chatId: string, { user, repos }: RequestContext): Promise<NextResponse> {
  const chat = await repos.chats.findById(chatId);
  if (!chat) return notFound('Chat');

  const [messages, candidates, persona] = await Promise.all([
    repos.chats.getMessages(chatId),
    repos.characters.findByUserId(user.id),
    resolveUserIdentity(repos, user.id, chat, chat.activeTypingParticipantId ?? null),
  ]);

  // Presence is the room's: who the cast shows on a seat. Every candidate is a
  // workspace character, so the workspace list is all the cast needs.
  const roomCast = buildOutwardCast(chat, ROOM_VIEWER, new Map(candidates.map((c) => [c.id, c])), { ledger: await loadOutwardLedger(chat.id) });
  const mentions = findAbsentMentions({
    messages: messages as Parameters<typeof findAbsentMentions>[0]['messages'],
    candidates,
    isInRoom: presenceOf({ cast: roomCast, chatType: chat.chatType, personaName: persona.name }),
    userCharacterName: persona.name,
  });

  // The portrait is for the operator's sidebar only; it never reaches the card.
  const imageIdById = new Map(candidates.map((c) => [c.id, c.defaultImageId ?? null]));
  const withAvatars = await Promise.all(
    mentions.map(async (m) => {
      const imageId = imageIdById.get(m.characterId) ?? null;
      const avatar = imageId ? await resolveCharacterAvatar(imageId, repos).catch(() => null) : null;
      return { ...m, avatarUrl: avatar?.url ?? null };
    }),
  );

  logger.debug('[Chats v1] Read absent-character mentions', {
    chatId,
    mentions: mentions.length,
    withAvatars: withAvatars.filter((m) => m.avatarUrl).length,
    context: 'absent-mentions',
  });
  return successResponse({ mentions: withAvatars });
}
