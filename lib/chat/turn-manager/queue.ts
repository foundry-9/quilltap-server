/**
 * Turn Queue Management
 *
 * Functions for managing the participant turn queue.
 *
 * The stored value (`chat.turnQueue`) is a JSON list of participant ids, first
 * to speak first. The operator adds and removes entries (`?action=turn-queue` /
 * `turn-dequeue`), and a seat leaves it when it has had its turn: struck by
 * `state.ts` where its line is saved or its turn is spent without one, or
 * popped by the chain that calls on it.
 */

import { turnManagerLogger as logger } from './logger';
import type { TurnState } from './types';
import type { ChatParticipantBase } from '@/lib/schemas/types';
import { isParticipantPresent } from '@/lib/schemas/participant-seats';
import { parseCycleOrder } from './cycle-order';

/** The queue a chat row holds, without seats that have left the scene or the chat. */
export function parseTurnQueue(
  json: string | null | undefined,
  participants: readonly ChatParticipantBase[],
): string[] {
  // The same JSON id list the rotation is stored as.
  return parseCycleOrder(json).filter((id) => participants.some((p) => p.id === id && isParticipantPresent(p.status)));
}

/**
 * Adds a participant to the turn queue.
 * They will speak in order when it becomes their turn.
 */
export function addToQueue(
  currentState: TurnState,
  participantId: string
): TurnState {
  // Don't add duplicates
  if (currentState.queue.includes(participantId)) {
    return currentState;
  }

  return {
    ...currentState,
    queue: [...currentState.queue, participantId],
  };
}

/**
 * Removes a participant from the turn queue.
 */
export function removeFromQueue(
  currentState: TurnState,
  participantId: string
): TurnState {
  return {
    ...currentState,
    queue: currentState.queue.filter(id => id !== participantId),
  };
}

/**
 * Pops the next participant from the queue and returns the updated state.
 * Returns the participant ID that was removed, or null if queue was empty.
 */
export function popFromQueue(
  currentState: TurnState
): { state: TurnState; participantId: string | null } {
  if (currentState.queue.length === 0) {
    return { state: currentState, participantId: null };
  }

  const [participantId, ...rest] = currentState.queue;
  return {
    state: {
      ...currentState,
      queue: rest,
    },
    participantId,
  };
}

/**
 * Nudges a participant to speak immediately.
 * If they're already in queue, moves them to front.
 * If not in queue, adds them to front.
 */
export function nudgeParticipant(
  currentState: TurnState,
  participantId: string
): TurnState {
  // Remove from current position in queue (if present)
  const filteredQueue = currentState.queue.filter(id => id !== participantId);

  // Add to front of queue
  return {
    ...currentState,
    queue: [participantId, ...filteredQueue],
  };
}

/**
 * Resets the turn cycle when user skips their turn.
 * This clears the spokenSinceUserTurn list so characters become eligible again.
 * Unlike a user message which fully resets, this preserves the queue.
 */
export function resetCycleForUserSkip(currentState: TurnState): TurnState {
  return {
    ...currentState,
    spokenSinceUserTurn: [],
    // Drop the drawn rotation too: a cycle that starts over draws a fresh order
    // rather than replaying the tail of the one it abandoned.
    cycleOrder: [],
    // Keep lastSpeakerId to avoid immediate repeat
    // Keep queue intact
  };
}
