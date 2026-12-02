/**
 * A figure in a picture: what the room sees of a character, beside the real
 * character the mechanics run on.
 *
 * Every image pipeline (story backgrounds, `generate_image`, avatars) draws a
 * seated character from the outward door's room view — name, pronouns,
 * physical description, `humanoid` — and keeps looking the equipped outfit,
 * the Inventory and the vault up by the participant's real `characterId`
 * (the disguise spec's rule 3: mechanics run on the truth, appearances run
 * through the door).
 *
 * @module image-gen/depicted-figure
 */

import { logger } from '@/lib/logger';
import type { ChatParticipantBase } from '@/lib/schemas/chat.types';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import {
  outwardOf,
  type OutwardCast,
  type OutwardCharacter,
  type OutwardSubject,
} from '@/lib/characters/outward';

const CONTEXT = 'image-gen.depicted-figure';

/** One character as a picture draws them. */
export interface DepictedFigure {
  /** The real character on the seat — mechanics only: the outfit, the Inventory, the vault. */
  characterId: string;
  /** What the picture shows of them: the room's view. */
  outward: OutwardCharacter;
}

/**
 * The seat a character occupies in a chat, when only the character is known:
 * a present seat first, then one stepped away, then a removed one.
 */
export function seatIdForCharacter(
  participants: ReadonlyArray<Pick<ChatParticipantBase, 'id' | 'characterId' | 'status'>> | null | undefined,
  characterId: string,
): string | null {
  const mine = (participants ?? []).filter(p => p.characterId === characterId);
  const rank = (p: Pick<ChatParticipantBase, 'status'>) =>
    isParticipantPresent(p.status) ? 0 : p.status !== 'removed' ? 1 : 2;
  const best = [...mine].sort((a, b) => rank(a) - rank(b))[0];
  return best?.id ?? null;
}

/**
 * A character as the cast's viewer sees them: their seat's outward character
 * when they hold one in the cast's chat, else their own outward facts.
 */
export function figureInCast(
  cast: OutwardCast,
  participants: ReadonlyArray<Pick<ChatParticipantBase, 'id' | 'characterId' | 'status'>> | null | undefined,
  character: OutwardSubject,
): DepictedFigure {
  const seatId = seatIdForCharacter(participants, character.id);
  const seat = seatId ? cast.seat(seatId) : null;
  logger.debug('Resolved a depicted figure from the cast', {
    context: CONTEXT,
    chatId: cast.chatId,
    characterId: character.id,
    seated: !!seat,
  });
  return {
    characterId: character.id,
    outward: seat?.outward ?? outwardOf(character, cast.viewer),
  };
}

/**
 * Whether the picture shows the character as themself — the outward face is
 * known to be the very character on the seat. Anything read from the real
 * character's vault (the depiction guidelines) applies only then.
 */
export function wearsOwnFace(figure: Pick<DepictedFigure, 'characterId'> & { outward: Pick<OutwardCharacter, 'knownCharacterId'> }): boolean {
  return figure.outward.knownCharacterId === figure.characterId;
}
