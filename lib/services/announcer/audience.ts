/**
 * Audience resolution for ad-hoc announcements (Insert Announcement composer).
 *
 * An announcement is public by default. When the operator names an audience,
 * the bubble is posted as a whisper — so the ids they send must be re-verified
 * against the chat's *current* participants before anything is persisted. A
 * dangling id would produce a message no character can ever see and no filter
 * would ever surface: a whisper into the void.
 *
 * Shared by the post action (which refuses unknown ids) and the preview action
 * (which uses the resolved names to tell the character who they are addressing).
 * Those names go to a model, and its line to the room, so they come from the
 * outward door.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { loadOutwardCast, ROOM_VIEWER, seatViewer, type OutwardCast, type OutwardCastChat } from '@/lib/characters/outward';

export interface ResolvedAnnouncementAudience {
  /** Ids to persist — null when the announcement is public. */
  targetParticipantIds: string[] | null;
  /** Names of the resolved targets, in the order requested. Empty when no announcer was given. */
  targetNames: string[];
  /** Requested ids that are not current participants of this chat. */
  unknownIds: string[];
}

const PUBLIC: ResolvedAnnouncementAudience = {
  targetParticipantIds: null,
  targetNames: [],
  unknownIds: [],
};

/**
 * The room as the announcing character knows it: through its own seat when it
 * has one, as the room does when it has none.
 *
 * @throws RepositoryReadError when the room cannot be read
 */
export function loadAnnouncerCast(chat: OutwardCastChat, announcerCharacterId: string): Promise<OutwardCast> {
  const seat = chat.participants.find(p => p.characterId === announcerCharacterId && p.status !== 'removed');
  return loadOutwardCast(chat, seat ? seatViewer(seat.id) : ROOM_VIEWER);
}

/** A seat's name in that cast. One whose character cannot be read is still there, without a name. */
export function nameInCast(cast: OutwardCast, participantId: string): string {
  return cast.seat(participantId)?.outward.name.trim() || 'Someone';
}

/**
 * Resolve a requested audience against a chat's participants.
 *
 * Duplicates collapse and order is preserved. A removed participant is not a
 * valid target: whispering to someone who has left the scene is exactly the
 * dangling case this guards against. Callers decide what to do with
 * `unknownIds` — the post action rejects, the preview action ignores them and
 * carries on with whatever resolved.
 *
 * With `announcerCharacterId`, the targets are named as that character knows
 * them ({@link loadAnnouncerCast}). Without it no name is read.
 *
 * @throws RepositoryReadError when they are to be named and the room cannot be read
 */
export async function resolveAnnouncementAudience(
  chatId: string,
  requested: string[] | null | undefined,
  announcerCharacterId?: string,
): Promise<ResolvedAnnouncementAudience> {
  if (!requested || requested.length === 0) {
    return PUBLIC;
  }

  const repos = getRepositories();
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return { targetParticipantIds: null, targetNames: [], unknownIds: [...new Set(requested)] };
  }

  const byId = new Map(
    chat.participants
      .filter(p => !p.removedAt && p.status !== 'removed')
      .map(p => [p.id, p] as const),
  );

  const targetParticipantIds: string[] = [];
  const unknownIds: string[] = [];
  for (const id of new Set(requested)) {
    if (byId.has(id)) {
      targetParticipantIds.push(id);
    } else {
      unknownIds.push(id);
    }
  }

  const cast = announcerCharacterId && targetParticipantIds.length > 0
    ? await loadAnnouncerCast(chat, announcerCharacterId)
    : null;
  const targetNames = cast ? targetParticipantIds.map(id => nameInCast(cast, id)) : [];

  logger.debug('[Announcer] Resolved announcement audience', {
    context: 'announcer',
    chatId,
    requestedCount: requested.length,
    resolvedCount: targetParticipantIds.length,
    unknownCount: unknownIds.length,
    namedFor: cast?.viewer.kind ?? null,
  });

  return {
    targetParticipantIds: targetParticipantIds.length > 0 ? targetParticipantIds : null,
    targetNames,
    unknownIds,
  };
}
