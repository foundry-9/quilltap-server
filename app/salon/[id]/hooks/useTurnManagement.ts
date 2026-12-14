'use client'

import { useCallback, useMemo } from 'react'
import { showErrorToast, showInfoToast } from '@/lib/toast'
import type {
  TurnState,
  TurnSelectionResult,
} from '@/lib/chat/turn-manager'
import {
  nudgeParticipant,
  addToQueue,
  removeFromQueue,
  isUserDrivenSeat,
} from '@/lib/chat/turn-manager'
import type { ChatParticipantBase } from '@/lib/schemas/types'
import { postChatAction } from './chat-actions'

/** A turn action the server refused, with a Retry that runs it again. */
function showRetryToast(message: string, retry: () => unknown): void {
  showErrorToast(message, { action: { label: 'Retry', onClick: () => { void retry() } } })
}

export interface TurnManagementActions {
  handleNudge: (participantId: string) => void | Promise<void>
  handleQueue: (participantId: string) => void | Promise<void>
  handleDequeue: (participantId: string) => void | Promise<void>
  handleContinue: () => void | Promise<void>
  handleSkipUserTurn: (participantId: string) => void | Promise<void>
}

/**
 * Server response from the turn action API
 */
interface TurnActionResponse {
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

/**
 * Call the backend turn action API to persist state changes
 */
/** The `?action=` each turn action is sent as. */
const TURN_ACTION_NAMES = {
  nudge: 'turn-nudge',
  queue: 'turn-queue',
  dequeue: 'turn-dequeue',
  query: 'turn-query',
  skipUserTurn: 'turn-skip-user',
} as const

async function callTurnAction(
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
function applyServerResponse(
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

export function useTurnManagement(
  chatId: string,
  participantsAsBase: ChatParticipantBase[],
  turnState: TurnState,
  userParticipantId: string | null,
  setTurnState: (state: TurnState) => void,
  setTurnSelectionResult: (result: TurnSelectionResult | null) => void,
  triggerContinueMode: (participantId: string, nudge?: boolean) => Promise<void>,
  /** Seats the human is impersonating this session (Bug 44 overlay; their `controlledBy` stays `'llm'`). */
  impersonatingParticipantIds: readonly string[] = [],
) {
  const hasActiveCharacters = useMemo(() => {
    return participantsAsBase.filter(p => p.type === 'CHARACTER' && p.isActive && p.controlledBy !== 'user').length > 0
  }, [participantsAsBase])

  const handleNudge = useCallback(async (participantId: string) => {
    // Find participant to validate it's LLM-controlled
    const participantBase = participantsAsBase.find(p => p.id === participantId)

    // Safety check: only a character the model voices can be nudged for an AI
    // response. A seat the operator has taken over counts as theirs (the
    // overlay; its `controlledBy` stays `'llm'`, #672).
    if (participantBase && isUserDrivenSeat(participantBase, impersonatingParticipantIds)) {
      showErrorToast('A character you play cannot be nudged for an AI response. Use Queue instead.')
      return
    }

    // A nudge never lifts a pause. A paused room grants exactly the turn the
    // human asked for: the server runs this one and declines to chain past it,
    // so the floor comes straight back to the user.

    // The Host announces the summon as a persisted message once the request
    // reaches the server (see postHostNudgeAnnouncement in the orchestrator),
    // surfaced live over SSE — no client-only ephemeral note.

    // Optimistic local update for immediate UI feedback
    const newTurnState = nudgeParticipant(turnState, participantId)
    setTurnState(newTurnState)

    // Trigger immediate response generation directly — do NOT also add to
    // the turn queue via callTurnAction('nudge'), because triggerContinueMode
    // already requests a response for this participant.  Adding them to the
    // queue as well causes the server-side chain loop to pop the queue entry
    // and generate a second (duplicate) response.
    // Nudge is an explicit summon → withhold the "nothing to add" skip option.
    triggerContinueMode(participantId, true)
  }, [turnState, participantsAsBase, setTurnState, triggerContinueMode, impersonatingParticipantIds])

  const handleQueue = useCallback(async function queue(participantId: string) {
    // Optimistic local update for immediate UI feedback
    const newTurnState = addToQueue(turnState, participantId)
    setTurnState(newTurnState)

    // Persist to backend and get authoritative state
    const response = await callTurnAction(chatId, 'queue', participantId)
    if (response) {
      applyServerResponse(response, setTurnState, setTurnSelectionResult, turnState)
    } else {
      // The server refused: take the optimistic change back and say so (#306).
      setTurnState(turnState)
      showRetryToast('Could not add them to the queue. Please try again.', () => queue(participantId))
    }
  }, [chatId, turnState, setTurnState, setTurnSelectionResult])

  const handleDequeue = useCallback(async function dequeue(participantId: string) {
    // Optimistic local update for immediate UI feedback
    const newTurnState = removeFromQueue(turnState, participantId)
    setTurnState(newTurnState)

    // Persist to backend and get authoritative state
    const response = await callTurnAction(chatId, 'dequeue', participantId)
    if (response) {
      applyServerResponse(response, setTurnState, setTurnSelectionResult, turnState)
    } else {
      // The server refused: take the optimistic change back and say so (#306).
      setTurnState(turnState)
      showRetryToast('Could not take them out of the queue. Please try again.', () => dequeue(participantId))
    }
  }, [chatId, turnState, setTurnState, setTurnSelectionResult])

  const handleContinue = useCallback(async function continueTurn() {
    // Edge case: No active characters
    if (!hasActiveCharacters) {
      showErrorToast('No characters available. Add a character to continue.')
      return
    }

    // Query the server for the authoritative next speaker
    const response = await callTurnAction(chatId, 'query')

    if (!response) {
      showRetryToast('Failed to determine next speaker. Please try again.', continueTurn)
      return
    }

    applyServerResponse(response, setTurnState, setTurnSelectionResult, turnState)

    const { nextSpeakerId, nextSpeakerControlledBy } = response.turn

    if (!nextSpeakerId) {
      showInfoToast('No characters available to speak. Try adding or activating a character.')
      return
    }
    // The operator's own seat (or another seat they drive) is on deck: nothing
    // to summon. Next Round in Turns mode lands here whenever a fresh round
    // opens on the operator.
    if (
      nextSpeakerId === userParticipantId
      || nextSpeakerControlledBy === 'user'
      || impersonatingParticipantIds.includes(nextSpeakerId)
    ) {
      showInfoToast('The floor is yours — post a line, or skip your turn.')
      return
    }
    triggerContinueMode(nextSpeakerId)
  }, [chatId, hasActiveCharacters, userParticipantId, turnState, setTurnState, setTurnSelectionResult, triggerContinueMode, impersonatingParticipantIds])

  // Skip is offered whenever the human can type as a seat — their own character
  // OR one they are impersonating — whether or not the rotation has formally
  // landed on it (bug 123). The server's `skipUserTurn` accepts any user-driven
  // seat (`isUserDrivenSeat`), records the pass, and picks the next speaker from
  // there; the client's guard must agree, so it reads the overlay too rather than
  // the bare `controlledBy` column (Bug 44).
  const handleSkipUserTurn = useCallback(async function skipTurn(participantId: string) {
    const participant = participantsAsBase.find(p => p.id === participantId)
    if (!participant || !isUserDrivenSeat(participant, impersonatingParticipantIds)) {
      showErrorToast('Only a character you are speaking as can be skipped.')
      return
    }

    // Like a nudge, a skip is one explicit turn and nothing more: a paused room
    // answers with the seat the skip hands the floor to, then falls quiet again.

    const response = await callTurnAction(chatId, 'skipUserTurn', participantId)
    if (!response) {
      showRetryToast('Failed to skip turn. Please try again.', () => skipTurn(participantId))
      return
    }

    applyServerResponse(response, setTurnState, setTurnSelectionResult, turnState)

    const { nextSpeakerId, nextSpeakerControlledBy } = response.turn
    if (nextSpeakerId && nextSpeakerControlledBy !== 'user' && !impersonatingParticipantIds.includes(nextSpeakerId)) {
      triggerContinueMode(nextSpeakerId)
    }
  }, [chatId, participantsAsBase, turnState, setTurnState, setTurnSelectionResult, triggerContinueMode, impersonatingParticipantIds])

  return {
    handleNudge,
    handleQueue,
    handleDequeue,
    handleContinue,
    handleSkipUserTurn,
    hasActiveCharacters,
  }
}
