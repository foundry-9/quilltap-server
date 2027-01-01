/**
 * Who is in a chat's seats: whether a participant is present, whether the
 * human drives a seat, and which seat is the user's own. Pure, with type-only
 * imports, so the browser can read it. `./chat.types` re-exports all three.
 *
 * @module lib/schemas/participant-seats
 */

import type { ChatParticipantBase, ParticipantStatus } from './chat.types';

/**
 * Check if a participant is present in the scene (active or silent).
 * Both states participate in turns and can perceive what happens.
 */
export function isParticipantPresent(status: ParticipantStatus): boolean {
  return status === 'active' || status === 'silent';
}

/**
 * A chat's characters that are present, in seat order, whoever plays them. A
 * seat without a status counts as active, the schema's default.
 */
export function presentCharacterSeats<P extends { type: ChatParticipantBase['type']; status?: ParticipantStatus | null }>(
  chat: { participants: readonly P[] },
): P[] {
  return chat.participants.filter((p) => p.type === 'CHARACTER' && isParticipantPresent(p.status ?? 'active'));
}

/**
 * The seat that speaks for a character an old chat may seat twice: the first
 * that is present, else the first that stepped away, else a removed one.
 */
export function decidingSeatOf<P extends Pick<ChatParticipantBase, 'characterId' | 'status'>>(
  participants: readonly P[],
  characterId: string,
): P | undefined {
  const seats = participants.filter((p) => p.characterId === characterId);
  return seats.find((p) => isParticipantPresent(p.status)) ?? seats.find((p) => p.status !== 'removed') ?? seats[0];
}

/**
 * Why a seat cannot be removed from a chat, or null when it can: it is not in
 * the chat, or nobody would be left present. The one statement of the rule, for
 * the removal (`removeParticipant`) and for a request that must know before it
 * saves anything else.
 */
export function seatRemovalRefusal(
  participants: readonly Pick<ChatParticipantBase, 'id' | 'status'>[],
  participantId: string,
): 'not-found' | 'last-present' | null {
  if (!participants.some((p) => p.id === participantId)) return 'not-found';
  return participants.some((p) => p.id !== participantId && isParticipantPresent(p.status))
    ? null
    : 'last-present';
}

/**
 * True when the human is driving this seat right now — either because they own
 * it (`controlledBy === 'user'`) or because they are impersonating it this
 * session (its id is in `impersonatingParticipantIds`).
 *
 * Impersonation is an OVERLAY on top of ownership (Bug 44): the seat's durable
 * `controlledBy` column is left untouched, so any reader that means "who is
 * typing right now / who does NOT get an LLM turn / whose voice a typed message
 * carries" must consult this helper rather than the bare column. Readers that
 * mean "who OWNS this seat" (the stable user seat, `isAllLLM`, the identity
 * stacks) deliberately keep reading `controlledBy` — that stability is what
 * keeps the seat from moving mid-conversation.
 */
export function isUserDrivenSeat(
  participant: Pick<ChatParticipantBase, 'id' | 'controlledBy'>,
  impersonatingParticipantIds?: readonly string[] | null
): boolean {
  if (participant.controlledBy === 'user') return true;
  return Array.isArray(impersonatingParticipantIds)
    && impersonatingParticipantIds.includes(participant.id);
}

/**
 * The seat a chat's user speaks from, for `{{me}}` and the like: the first
 * present seat the user owns, else the first present seat they impersonate.
 * `undefined` when there is none. Removed and absent seats never count. A
 * seat without a status (a client row that omits it) counts as active, the
 * schema's default. The one statement of the rule, for the image-generation
 * route (`userSeatOfChat`) and the dialog that names the seat (#632).
 */
export function userSeatOf<P extends {
  id: string;
  controlledBy?: ChatParticipantBase['controlledBy'] | null;
  status?: ParticipantStatus | null;
}>(
  participants: readonly P[],
  impersonatingParticipantIds?: readonly string[] | null
): P | undefined {
  const present = participants.filter((p) => isParticipantPresent(p.status ?? 'active'));
  return present.find((p) => p.controlledBy === 'user')
    ?? present.find((p) =>
      isUserDrivenSeat({ id: p.id, controlledBy: p.controlledBy ?? 'llm' }, impersonatingParticipantIds));
}
