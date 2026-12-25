/**
 * Turn State Management
 *
 * Functions for initializing and calculating turn state.
 */

import { turnManagerLogger as logger } from './logger';
import type { TurnState, CalculateTurnStateOptions } from './types';
import type { ChatEvent, ChatParticipantBase, MessageEvent } from '@/lib/schemas/types';
import { hasWhisperTargets } from '@/lib/schemas/chat.types';
import { isTurnPassMessage } from './skip-signal';
import { getPresentCharacterSeats } from './utils';
import { parseCycleOrder } from './cycle-order';
import { parseTurnQueue } from './queue';

/**
 * Creates a fresh turn state (e.g., for a new chat or after reset) NOTE: This is
 * exported to the browser as well (`client.ts`), so it MUST NOT contain any side effects
 * like logging.
 */
export function createInitialTurnState(): TurnState {
  return {
    spokenSinceUserTurn: [],
    currentTurnParticipantId: null,
    queue: [],
    lastSpeakerId: null,
    cycleOrder: [],
  };
}

/**
 * Calculates turn state, sourcing `spokenSinceUserTurn` (semantically "spoken
 * this cycle") from the chat row's persisted field rather than walking message
 * history. `lastSpeakerId` is still derived from history — the most recent
 * non-whisper USER or ASSISTANT message with a participantId.
 *
 * USER and ASSISTANT messages count symmetrically — user-controlled
 * characters take turns in the rotation by the human typing as them.
 */
export function calculateTurnStateFromHistory(
  options: CalculateTurnStateOptions
): TurnState {
  const { messages, participants, spokenThisCycleParticipantIds, cycleOrderParticipantIds, turnQueue } = options;
  const state = createInitialTurnState();

  if (turnQueue) state.queue = parseTurnQueue(turnQueue, participants);

  // The cycle's drawn rotation, straight off the chat row. Never drawn here —
  // `calculateTurnStateFromHistory` is pure and runs on the client too; drawing
  // and persisting is `resolveCycleOrder`'s job alone.
  state.cycleOrder = parseCycleOrder(cycleOrderParticipantIds);

  // Source spokenThisCycle from persisted state (defaults to empty).
  if (spokenThisCycleParticipantIds) {
    try {
      const parsed = JSON.parse(spokenThisCycleParticipantIds);
      if (Array.isArray(parsed)) {
        state.spokenSinceUserTurn = parsed.filter((id): id is string => typeof id === 'string');
      }
    } catch {
      // Default to empty cycle on parse failure — recovers naturally on next save.
    }
  }

  // lastSpeakerId = most recent non-whisper message with a participantId.
  // A Host turn-pass record occupies the floor position of the character who
  // passed (stall prevention): without this, the last substantive speaker
  // would stay permanently unpickable while everyone else ping-pongs passes.
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (isTurnPassMessage(msg)) {
      state.lastSpeakerId = msg.hostEvent.participantId;
      break;
    }
    if (msg.role !== 'USER' && msg.role !== 'ASSISTANT') continue;
    if (!msg.participantId) continue;
    if (hasWhisperTargets(msg)) continue;
    state.lastSpeakerId = msg.participantId;
    break;
  }

  return state;
}

/**
 * Updates turn state after a message is sent. Call this after saving each
 * message to keep in-memory state current.
 *
 * USER and ASSISTANT messages are treated symmetrically — user-controlled
 * characters take turns in the rotation. `spokenSinceUserTurn` accumulates
 * across the cycle and only clears when the cycle wraps (i.e. when everyone
 * has spoken at least once); cycle wrap is signalled by `selectNextSpeaker`
 * returning `cycleComplete: true` and is applied by the orchestrator's
 * persisted-state writer.
 */
export function updateTurnStateAfterMessage(
  currentState: TurnState,
  message: MessageEvent,
  _userParticipantId: string | null
): TurnState {
  if (message.role !== 'USER' && message.role !== 'ASSISTANT') return currentState;
  if (!message.participantId) return currentState;
  // Whisper messages don't affect turn order
  if (hasWhisperTargets(message)) return currentState;

  const newState = { ...currentState };
  const participantId = message.participantId;

  if (!newState.spokenSinceUserTurn.includes(participantId)) {
    newState.spokenSinceUserTurn = [...newState.spokenSinceUserTurn, participantId];
  }

  newState.lastSpeakerId = participantId;
  newState.queue = newState.queue.filter(id => id !== participantId);
  newState.cycleOrder = newState.cycleOrder.filter(id => id !== participantId);
  newState.currentTurnParticipantId = null;

  return newState;
}

/**
 * The seat whose turn a saved message takes, or `null` when it takes nobody's:
 * not a USER or ASSISTANT line, no participant, a whisper, or a regenerated
 * version of a line already said. The original of a swipe group (index 0) was a
 * turn; the versions after it are not, whatever round they are made in. The
 * spoken list, the rotation and the queue all ask here, so they cannot disagree.
 */
function turnTakenBy(message: ChatEvent): string | null {
  if (message.type !== 'message') return null;
  if (message.role !== 'USER' && message.role !== 'ASSISTANT') return null;
  if (!message.participantId) return null;
  if (hasWhisperTargets(message)) return null;
  if (message.swipeGroupId && (message.swipeIndex ?? 0) > 0) return null;
  return message.participantId;
}

function parseSpokenThisCycle(currentSpokenJson: string | null | undefined): string[] {
  if (!currentSpokenJson) return [];
  try {
    const parsed = JSON.parse(currentSpokenJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((id): id is string => typeof id === 'string');
    }
  } catch {
    // Treat as empty cycle; we'll overwrite.
  }
  return [];
}

/**
 * Whether recording `participantId` completes the cycle: every present
 * CHARACTER seat has then spoken (or passed) at least once. This is the exact
 * moment {@link advanceSpokenThisCycle} wraps the list, so the two can never
 * disagree. Read against the list *before* the turn is recorded — once
 * persisted, a wrap has already reset it to just the new speaker.
 */
function closesCycleWith(
  participantId: string,
  participants: ChatParticipantBase[],
  current: string[],
): boolean {
  const activeIds = new Set(getPresentCharacterSeats(participants).map(p => p.id));
  if (activeIds.size === 0) return false;
  const next = current.includes(participantId) ? current : [...current, participantId];
  return next.filter(id => activeIds.has(id)).length >= activeIds.size;
}

/**
 * Core of the two cycle-advance helpers: record `participantId` as having taken
 * a turn this cycle, wrapping the list to just that id once every active
 * CHARACTER participant has spoken. Returns the JSON to persist, or `null` when
 * no write is needed. Shared by {@link computeSpokenThisCycleAfterMessage} and
 * {@link computeSpokenThisCycleAfterSkip}.
 */
function advanceSpokenThisCycle(
  participantId: string,
  participants: ChatParticipantBase[],
  currentSpokenJson: string | null | undefined,
): string | null {
  const current = parseSpokenThisCycle(currentSpokenJson);

  // Cycle wrap: when every active CHARACTER participant has spoken at least
  // once this cycle, reset to just the new speaker so the next round starts
  // fresh. This matches the wrap behavior `selectNextSpeaker` produces when
  // it returns `cycleComplete: true`.
  if (closesCycleWith(participantId, participants, current)) {
    return JSON.stringify([participantId]);
  }

  if (current.includes(participantId)) return null; // no-op
  return JSON.stringify([...current, participantId]);
}

/**
 * Whether a character's turn (a spoken line or a pass) by `participantId`
 * closes the current cycle, judged against the persisted
 * `spokenThisCycleParticipantIds` read *before* the turn is recorded. Turns
 * mode stops its chain on exactly this signal.
 */
export function turnClosesCycle(
  participantId: string,
  participants: ChatParticipantBase[],
  spokenBeforeJson: string | null | undefined,
): boolean {
  return closesCycleWith(participantId, participants, parseSpokenThisCycle(spokenBeforeJson));
}

/**
 * Returns the next value for `chat.spokenThisCycleParticipantIds` after the
 * given message is persisted, or `null` if the field should not change (the
 * message is nobody's turn, see {@link turnTakenBy}).
 *
 * The list wraps (resets to just the new speaker) once every active CHARACTER
 * participant has spoken at least once this cycle. This mirrors the
 * cycle-wrap logic in `selectNextSpeaker`: when the set of spoken participants
 * matches the active set, the next round starts fresh with only the new
 * speaker recorded.
 *
 * Returns the JSON-encoded string ready for the chat-row update, or `null`
 * to signal "no write needed". Returning `null` (rather than the existing
 * value) lets callers skip the column entirely in their update payload.
 */
export function computeSpokenThisCycleAfterMessage(
  message: ChatEvent,
  participants: ChatParticipantBase[],
  currentSpokenJson: string | null | undefined,
): string | null {
  const speakerId = turnTakenBy(message);
  if (!speakerId) return null;

  return advanceSpokenThisCycle(speakerId, participants, currentSpokenJson);
}

/**
 * Returns the next value for `chat.spokenThisCycleParticipantIds` after a
 * skip-user-turn action. The given user-controlled participant is appended to
 * the cycle (as if they had taken a turn), so the rotation can advance to the
 * next character without the human having to type. Cycle-wrap rules match
 * `computeSpokenThisCycleAfterMessage`.
 *
 * Returns `null` if the participantId is already recorded and no other change
 * is needed (the caller can skip the column in their update payload).
 */
export function computeSpokenThisCycleAfterSkip(
  skippedParticipantId: string,
  participants: ChatParticipantBase[],
  currentSpokenJson: string | null | undefined,
): string | null {
  return advanceSpokenThisCycle(skippedParticipantId, participants, currentSpokenJson);
}

/**
 * Returns the next value for `chat.cycleOrderParticipantIds` after the given
 * message is persisted, or `null` if the field should not change (the message
 * is nobody's turn, see {@link turnTakenBy}, or its speaker is not in the list).
 *
 * Consuming the rotation is pure bookkeeping — strike the speaker from the list
 * of who has yet to go — so it rides along at the same write chokepoints that
 * advance `spokenThisCycleParticipantIds`, needing neither talkativeness nor a
 * characters read. Drawing the *next* rotation, which does need both, is
 * `resolveCycleOrder`'s job and happens lazily at the following selection: an
 * emptied list is exactly the signal that the cycle is spent.
 */
export function computeCycleOrderAfterMessage(
  message: ChatEvent,
  currentCycleOrderJson: string | null | undefined,
): string | null {
  const speakerId = turnTakenBy(message);
  if (!speakerId) return null;

  return removeFromCycleOrder(speakerId, currentCycleOrderJson);
}

/**
 * Returns the next value for `chat.cycleOrderParticipantIds` after a
 * skip-user-turn action: the skipped seat has had its turn for cycle purposes,
 * so it leaves the rotation exactly as a posted message would take it out.
 * Mirrors {@link computeSpokenThisCycleAfterSkip}.
 */
export function computeCycleOrderAfterSkip(
  skippedParticipantId: string,
  currentCycleOrderJson: string | null | undefined,
): string | null {
  return removeFromCycleOrder(skippedParticipantId, currentCycleOrderJson);
}

function removeFromCycleOrder(
  participantId: string,
  currentCycleOrderJson: string | null | undefined,
): string | null {
  const current = parseCycleOrder(currentCycleOrderJson);
  if (!current.includes(participantId)) return null; // no-op
  return JSON.stringify(current.filter(id => id !== participantId));
}

/**
 * Returns the next value for `chat.turnQueue` after the given message is
 * persisted, or `null` if it should not change. A queued seat leaves the queue
 * when it speaks, however it came to speak: called by the chain, by Next Round,
 * by a Skip, or in a paused room that grants one turn at a time.
 */
export function computeTurnQueueAfterMessage(
  message: ChatEvent,
  currentQueueJson: string | null | undefined,
): string | null {
  const speakerId = turnTakenBy(message);
  if (!speakerId) return null;

  return computeTurnQueueAfterSkip(speakerId, currentQueueJson);
}

/** {@link computeTurnQueueAfterMessage} for a turn spent without a line: a pass, or tools and no words. */
export function computeTurnQueueAfterSkip(
  participantId: string,
  currentQueueJson: string | null | undefined,
): string | null {
  // The same strike as the rotation's, over the same kind of list.
  return removeFromCycleOrder(participantId, currentQueueJson);
}
