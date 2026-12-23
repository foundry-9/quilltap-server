/**
 * Turn Manager Utilities
 *
 * Helper functions for turn management.
 */

import type { TurnState, TurnSelectionResult } from './types';
import type { ChatParticipantBase } from '@/lib/schemas/types';
import { isParticipantPresent } from '@/lib/schemas/participant-seats';
import { isUserDrivenSeat } from '@/lib/schemas/participant-seats';

/**
 * Gets the queue position for a participant (1-indexed), or 0 if not in queue.
 */
export function getQueuePosition(state: TurnState, participantId: string): number {
  const index = state.queue.indexOf(participantId);
  return index === -1 ? 0 : index + 1;
}

/**
 * Checks if it's a specific participant's turn.
 */
export function isParticipantsTurn(
  state: TurnState,
  participantId: string,
  selectionResult: TurnSelectionResult
): boolean {
  return selectionResult.nextSpeakerId === participantId;
}

/**
 * Checks if it's the user's turn (no AI character should speak).
 *
 * Two shapes mean "the turn has closed":
 *   - `nextSpeakerId === null` — classic case, no character was picked at all
 *     (e.g. only LLM-controlled chats where the cycle completed).
 *   - `reason === 'user_turn'` — the rotation landed on a user-controlled
 *     CHARACTER participant, whose `nextSpeakerId` is the participant's own
 *     id (not null). This is the path introduced when user characters
 *     joined the talkativeness rotation.
 *
 * Both branches must be recognized; downstream code (memory extraction,
 * orchestrator chain control, UI banners) keys off this to decide whether
 * the human now has the floor.
 */
export function isUsersTurn(selectionResult: TurnSelectionResult): boolean {
  return selectionResult.nextSpeakerId === null || selectionResult.reason === 'user_turn';
}

/**
 * Gets a human-readable explanation of why a participant was selected.
 */
export function getSelectionExplanation(result: TurnSelectionResult): string {
  switch (result.reason) {
    case 'queue':
      return 'Selected from queue (manually nudged/queued)';
    case 'cycle_order':
      return "Next in this cycle's drawn rotation";
    case 'weighted_selection':
      return 'Selected by weighted random based on talkativeness';
    case 'only_character':
      return 'Only character in chat';
    case 'user_turn':
      return "User's turn - waiting for user input";
    case 'cycle_complete':
      return 'All characters have spoken this cycle - waiting for user';
    default:
      return 'Unknown selection reason';
  }
}

/**
 * Whether the human drives a seat right now (ownership or the impersonation
 * overlay). It lives with the participant schema (`lib/schemas/chat.types.ts`)
 * so lower layers (the image prompt expansion) ask the same door (#633).
 */
export { isUserDrivenSeat };

/**
 * Finds the first user-controlled participant in the participants list.
 *
 * This is an OWNERSHIP reader — it intentionally reads `controlledBy` only and
 * ignores the impersonation overlay, because the "user seat" must stay put while
 * an impersonation comes and goes (Bug 44). Callers that need the seat the human
 * is currently speaking *as* want {@link findActiveUserParticipant} instead.
 * @deprecated Use findUserControlledParticipants for multi-impersonation support
 */
export function findUserParticipant(
  participants: ChatParticipantBase[]
): ChatParticipantBase | null {
  // Check for controlledBy='user'
  return participants.find(p =>
    isParticipantPresent(p.status) && p.controlledBy === 'user'
  ) ?? null;
}

/**
 * Finds the user-controlled participant the human is currently speaking as.
 *
 * When a chat has more than one user-controlled character, the "Speaking As"
 * selector (persisted as `chat.activeTypingParticipantId`, or supplied per-turn
 * via the send payload) decides whose voice a typed message carries. This is the
 * correct resolver for any path that attributes a human-authored message or names
 * the human in LLM context — preferring the selected speaker and falling back to
 * the first user-controlled participant when no valid selection exists.
 *
 * Prefer this over {@link findUserParticipant}, which always returns the first
 * user-controlled participant and silently mis-attributes in multi-speaker chats.
 *
 * Honours the impersonation overlay (Bug 44): when the selected
 * `activeTypingParticipantId` is a seat the human is currently impersonating,
 * it is returned even though its durable `controlledBy` is still `'llm'`. The
 * fallback stays on {@link findUserParticipant} (a genuine owner seat) — during
 * a solo impersonation there is no owner seat, but `addImpersonation` always
 * sets `activeTypingParticipantId`, so the selected branch resolves.
 */
export function findActiveUserParticipant(
  participants: ChatParticipantBase[],
  activeTypingParticipantId?: string | null,
  impersonatingParticipantIds?: readonly string[] | null
): ChatParticipantBase | null {
  if (activeTypingParticipantId) {
    const selected = participants.find(p =>
      p.id === activeTypingParticipantId &&
      isParticipantPresent(p.status) &&
      isUserDrivenSeat(p, impersonatingParticipantIds)
    );
    if (selected) return selected;
  }
  return findUserParticipant(participants);
}

/**
 * The character seats present in the room this turn: CHARACTER participants
 * whose status is present (active or silent) and who carry a `characterId`.
 * The one predicate for "who is in the scene" — turn skipping, cycle wrap,
 * responder resolution, and the multi-seat guard all read it.
 */
export function getPresentCharacterSeats(
  participants: ReadonlyArray<ChatParticipantBase>
): ChatParticipantBase[] {
  return participants.filter(p =>
    p.type === 'CHARACTER' && isParticipantPresent(p.status) && !!p.characterId
  );
}

/**
 * Gets all user-controlled participants (controlledBy === 'user').
 */
export function findUserControlledParticipants(
  participants: ChatParticipantBase[]
): ChatParticipantBase[] {
  return participants.filter(p =>
    isParticipantPresent(p.status) && p.controlledBy === 'user'
  );
}

/**
 * Gets all active LLM-controlled participants.
 * Replaces getActiveCharacterParticipants to work with controlledBy model.
 */
export function getActiveLLMParticipants(
  participants: ChatParticipantBase[]
): ChatParticipantBase[] {
  return participants.filter(p =>
    isParticipantPresent(p.status) &&
    p.characterId &&
    p.controlledBy === 'llm'
  );
}

/**
 * Gets all active character participants.
 * @deprecated Use getActiveLLMParticipants for proper controlledBy support
 */
export function getActiveCharacterParticipants(
  participants: ChatParticipantBase[]
): ChatParticipantBase[] {
  // For backwards compatibility, this now returns LLM-controlled participants
  return getActiveLLMParticipants(participants);
}

/**
 * Checks if a chat is a multi-character chat.
 * A chat is multi-character if it has:
 * - 2+ user-controlled participants, OR
 * - 1+ LLM-controlled participants
 * This reflects that multi-character controls are needed in these scenarios.
 */
export function isMultiCharacterChat(participants: ChatParticipantBase[]): boolean {
  const userControlled = findUserControlledParticipants(participants);
  const llmControlled = getActiveLLMParticipants(participants);
  return userControlled.length >= 2 || llmControlled.length >= 1;
}

/**
 * Checks if a chat is a group chat: two or more LLM-controlled characters in
 * the scene. Narrower than isMultiCharacterChat, which is true for any chat
 * with one LLM character. Read by the "Group Chats Only" avatar display mode.
 */
export function isGroupChat(participants: ChatParticipantBase[]): boolean {
  return getActiveLLMParticipants(participants).length >= 2;
}

/**
 * Whether a whisper in this chat would be kept from anybody (#775). A whisper
 * needs a third party: two or more model seats (the operator, seated or not,
 * is the third), or three or more present seats in all. A chat with one played
 * seat and one model seat has nobody to whisper past, so it is offered no
 * `whisper` tool. Narrower than isMultiCharacterChat, which is true for every
 * chat with a model seat because it answers "does this chat need the
 * multi-character controls".
 */
export function isWhisperableChat(participants: ChatParticipantBase[]): boolean {
  const llmSeats = getActiveLLMParticipants(participants).length
  if (llmSeats === 0) return false
  if (llmSeats >= 2) return true
  return llmSeats + findUserControlledParticipants(participants).length >= 3
}

/**
 * Checks if all participants are LLM-controlled (no user-controlled).
 * Used for all-LLM pause logic.
 */
export function isAllLLMChat(participants: ChatParticipantBase[]): boolean {
  const userControlled = findUserControlledParticipants(participants);
  return userControlled.length === 0;
}

/**
 * Whether a lone character has just answered and the floor returns to the
 * operator (bug 249). The selector answers "who could speak next" with the
 * same character (`only_character`) because it has nobody to alternate with,
 * but when a human is present that is not a reason to keep talking: the turn
 * is over. An all-LLM chat with no human presence, or an autonomous room,
 * keeps its monologue.
 *
 * One rule for the orchestrator (stop chaining) and the finalizer (report the
 * operator's floor, so the turn-close work — memory extraction — runs, #225).
 */
export function loneCharacterHasAnswered(args: {
  reason: TurnSelectionResult['reason'] | string;
  nextSpeakerId: string | null;
  lastSpeakerId: string | null;
  /** No user-controlled seat in the room (`isAllLLMChat`). */
  isAllLLM: boolean;
  userParticipantId: string | null;
  hasUserMessages: boolean;
  neverPauseForUser: boolean;
}): boolean {
  if (args.reason !== 'only_character') return false;
  if (args.nextSpeakerId === null || args.nextSpeakerId !== args.lastSpeakerId) return false;
  if (args.neverPauseForUser) return false;
  const hasUserPresence = args.userParticipantId !== null || args.hasUserMessages;
  const effectiveAllLLM = args.isAllLLM && !hasUserPresence;
  return !effectiveAllLLM;
}

/**
 * The seat the "your turn" banner speaks for — and the seat its Skip passes.
 *
 * Two different questions can both have an answer at once, and they are not the
 * same question:
 *
 *   - **Whose turn is it?** `turnSelectionResult.nextSpeakerId`.
 *   - **Whose voice will the composer take?** `activeTypingParticipantId`, via
 *     {@link findActiveUserParticipant}.
 *
 * With two seats the human drives (their own character plus an impersonated one,
 * or two owned characters) the two disagree routinely: the rotation moves on
 * every turn, the speaking-as does not (Bug 49's follow is a client-side default
 * and a reload restores the last *deliberate* choice). Bug 146 is what happens
 * when the banner answers the second question while the human reads it as the
 * first: it offers to pass a turn that is not outstanding, records a Host
 * turn-pass for a seat that never held the floor, and leaves the real turn where
 * it was — so the human is prompted again and has to pass twice.
 *
 * So: **the floor wins when there is one.** When the rotation has landed on a
 * seat the human drives, that seat is what the banner names and what Skip passes.
 * Only when the floor belongs to nobody the human drives — an LLM is up next, or
 * there is no selection yet — does it fall back to the composer's seat, which is
 * the off-turn "let someone else respond" affordance Bug 123 added.
 *
 * Returns null when neither is available (an all-LLM room, or a chat still
 * loading), which the caller reads as "no banner".
 */
export function resolveFloorSeatId(
  nextSpeakerId: string | null | undefined,
  participants: ChatParticipantBase[],
  impersonatingParticipantIds?: readonly string[] | null,
  speakingSeatId?: string | null,
): string | null {
  if (nextSpeakerId) {
    const onFloor = participants.find(p =>
      p.id === nextSpeakerId &&
      isParticipantPresent(p.status) &&
      isUserDrivenSeat(p, impersonatingParticipantIds)
    );
    if (onFloor) return onFloor.id;
  }
  return speakingSeatId ?? null;
}
