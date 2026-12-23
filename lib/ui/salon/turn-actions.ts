/**
 * The turn actions of a Salon chat (nudge, queue, dequeue, who is next, skip):
 * how each is asked for, and how the server's answer is laid over the turn
 * state on screen.
 *
 * Client-only.
 *
 * @module lib/ui/salon/turn-actions
 */

import type { TurnSelectionResult, TurnState } from '@/lib/chat/turn-manager/types'

import { postChatAction } from './chat-actions'

/**
 * Server response from the turn action API
 */
export interface TurnActionResponse {
  success: boolean
  action: string
  turn: {
    nextSpeakerId: string | null
    nextSpeakerName: string | null
    nextSpeakerControlledBy: string | null
    reason: string
    explanation: string
    cycleComplete: boolean
    isUsersTurn: boolean
  }
  state: {
    queue: string[]
    /**
     * The cycle's remaining rotation, as the server resolved it for this action.
     * The route has always sent it; the client used to declare only `queue` and
     * dropped it (bug 147), so a local recompute right after a turn action fell
     * back to a fresh weighted roll instead of following the rotation the server
     * had just drawn. Optional so an older response shape still parses.
     */
    cycleOrder?: string[]
  }
  participant?: {
    id: string
    name: string
    queuePosition: number
  }
}

/** The `?action=` each turn action is sent as. */
const TURN_ACTION_NAMES = {
  nudge: 'turn-nudge',
  queue: 'turn-queue',
  dequeue: 'turn-dequeue',
  query: 'turn-query',
  skipUserTurn: 'turn-skip-user',
} as const

/**
 * Call the backend turn action API to persist state changes
 */
export async function callTurnAction(
  chatId: string,
  action: 'nudge' | 'queue' | 'dequeue' | 'query' | 'skipUserTurn',
  participantId?: string,
): Promise<TurnActionResponse | null> {
  try {
    const body: Record<string, string> = {}
    if (participantId) {
      body.participantId = participantId
    }

    return await postChatAction<TurnActionResponse>(chatId, TURN_ACTION_NAMES[action], body)
  } catch (error) {
    console.error('[TurnManagement] API call failed', { action, participantId, error })
    return null
  }
}

/**
 * Update local turn state from server response
 */
export function applyServerResponse(
  response: TurnActionResponse,
  setTurnState: (state: TurnState) => void,
  setTurnSelectionResult: (result: TurnSelectionResult | null) => void,
  currentTurnState: TurnState,
) {
  // Update queue and rotation from the server's authoritative state. Both
  // matter: the rotation is what `selectNextSpeaker` follows, so dropping it
  // left the next local recompute guessing (bug 147).
  setTurnState({
    ...currentTurnState,
    queue: response.state.queue,
    ...(response.state.cycleOrder ? { cycleOrder: response.state.cycleOrder } : {}),
  })

  // Update selection result from server
  setTurnSelectionResult({
    nextSpeakerId: response.turn.nextSpeakerId,
    reason: response.turn.reason as TurnSelectionResult['reason'],
    cycleComplete: response.turn.cycleComplete,
  })
}
