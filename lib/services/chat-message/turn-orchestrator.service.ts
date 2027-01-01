import { createServiceLogger } from '@/lib/logging/create-logger'
import {
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  loadRoomCharacters,
  isAllLLMChat,
  loneCharacterHasAnswered,
  seatlessOperatorRoundAnswered,
  shouldPauseForAllLLM,
  isUserDrivenSeat,
  parseTurnQueue,
  resolveCycleOrder,
} from '@/lib/chat/turn-manager'
import type { MessageEvent } from '@/lib/schemas/types'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { nameOfSeatNow, type SpeakerNamesChat } from '@/lib/chat/speaker-names'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ProcessMessageResult } from './types'
import {
  encodeTurnStartEvent,
  encodeTurnCompleteEvent,
  encodeChainCompleteEvent,
  safeEnqueue,
} from './streaming.service'
import { triggerTurnMemoryExtraction } from './memory-trigger.service'
import { getErrorMessage } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import { isUnreadableError } from '@/lib/database/repository-errors'

/**
 * Guards on a multi-character chain: how many turns it may run and for how
 * long. Nothing here is about retrying a *failed* turn — that is the fallback
 * chain's job (`lib/llm/fallback/`), and it is per-call rather than per-chain.
 * (`maxRetries` / `retryDelayMs` used to sit here, declared and never read.)
 */
export interface ChainConfig {
  maxChainDepth: number      // default 20
  maxChainTimeMs: number     // default 300000 (5 minutes)
}

export const DEFAULT_CHAIN_CONFIG: ChainConfig = {
  maxChainDepth: 20,
  maxChainTimeMs: 300000,
}

export interface ChainDecision {
  chain: boolean
  participantId?: string
  characterName?: string
  reason: 'user_turn' | 'paused' | 'max_depth' | 'max_time' | 'error' | 'no_next_speaker' | 'cycle_complete' | 'continue'
  /**
   * How this turn's speaker was chosen — `queue` (popped from the manual turn
   * queue) or `algorithm` (weighted rotation). Threaded into the chained
   * `processMessage` so the "nothing to add" skip option is withheld for
   * queue-popped (summoned) turns. Only set when `chain` is true.
   */
  selectionReason?: 'queue' | 'algorithm'
}

const logger = createServiceLogger('TurnOrchestrator')

export interface ChainGuards {
  /**
   * Autonomous-room flag: when true, the all-LLM pause threshold
   * (`shouldPauseForAllLLM`) is bypassed and the chat is not marked
   * `isPaused`. The autonomous-room runner enforces its own budget caps
   * and lifecycle transitions; the in-chain pause would short-circuit it.
   */
  neverPauseForUser?: boolean
}

/**
 * Whether the chain goes on, and with whom. It is asked once a reply is saved,
 * so a failed read ends the chain there and does not fail the turn.
 */
export async function shouldChainNext(...args: Parameters<typeof decideChain>): Promise<ChainDecision> {
  try {
    return await decideChain(...args)
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[TurnOrchestrator] Could not read the chat to choose the next speaker; the chain ends', {
      chatId: args[1],
      error: getErrorMessage(error),
    })
    return { chain: false, reason: 'error' }
  }
}

async function decideChain(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userParticipantId: string | null,
  chainDepth: number,
  chainStartTime: number,
  config: ChainConfig = DEFAULT_CHAIN_CONFIG,
  guards: ChainGuards = {}
): Promise<ChainDecision> {
  // Re-read chat for fresh state (isPaused may have been set by stop button)
  const freshChat = await repos.chats.findById(chatId)
  if (!freshChat) {
    logger.warn('[TurnOrchestrator] Chat not found during chain', { chatId })
    return { chain: false, reason: 'error' }
  }

  // Check pause
  if (freshChat.isPaused) {
    logger.info('[TurnOrchestrator] Chat paused, stopping chain', { chatId, chainDepth })
    return { chain: false, reason: 'paused' }
  }

  // Check max depth
  if (chainDepth >= config.maxChainDepth) {
    logger.info('[TurnOrchestrator] Max chain depth reached', { chatId, chainDepth, maxChainDepth: config.maxChainDepth })
    return { chain: false, reason: 'max_depth' }
  }

  // Check max time
  const elapsed = Date.now() - chainStartTime
  if (elapsed >= config.maxChainTimeMs) {
    logger.info('[TurnOrchestrator] Max chain time reached', { chatId, chainDepth, elapsedMs: elapsed })
    return { chain: false, reason: 'max_time' }
  }

  // Get messages and compute turn state
  const messages = await repos.chats.getMessages(chatId)
  // A regenerated reply was one turn, however many versions of it are stored.
  const messageEvents = withoutSupersededSwipes(messages.filter(
    (m): m is typeof m & { type: 'message' } => m.type === 'message'
  ) as unknown as MessageEvent[])

  const turnState = calculateTurnStateFromHistory({
    messages: messageEvents,
    participants: freshChat.participants,
    userParticipantId,
    spokenThisCycleParticipantIds: freshChat.spokenThisCycleParticipantIds,
    cycleOrderParticipantIds: freshChat.cycleOrderParticipantIds,
  })

  // Check all-LLM pause thresholds
  // A chat is only truly all-LLM if there's no user-controlled participant AND
  // no USER messages in history (a user typing messages means a human is present)
  const isAllLLM = isAllLLMChat(freshChat.participants)
  const hasUserPresence = userParticipantId !== null
    || messageEvents.some(m => m.role === 'USER')
  const effectiveAllLLM = isAllLLM && !hasUserPresence
  if (effectiveAllLLM) {
    // Count assistant messages since last user message. Staff messages
    // (systemSender set — Host turn-pass notes, Lantern/Librarian whispers,
    // etc.) are ASSISTANT-role but are not character turns, so they must not
    // inflate the pause counter.
    let turnCount = 0
    for (let i = messageEvents.length - 1; i >= 0; i--) {
      if (messageEvents[i].role === 'USER') break
      if (messageEvents[i].systemSender) continue
      if (messageEvents[i].role === 'ASSISTANT') turnCount++
    }

    if (shouldPauseForAllLLM(turnCount) && turnCount > 0 && !guards.neverPauseForUser) {
      logger.info('[TurnOrchestrator] All-LLM pause threshold reached', { chatId, turnCount, chainDepth })
      // Pause the chat
      await repos.chats.update(chatId, { isPaused: true })
      return { chain: false, reason: 'paused' }
    }
  }

  // Check turn queue (persisted in DB)
  // A seat that has left the scene since it was queued is passed over.
  let turnQueue = parseTurnQueue(freshChat.turnQueue, freshChat.participants)

  let nextParticipantId: string | null = null
  let selectionReason: string = ''

  if (turnQueue.length > 0) {
    // Pop from the front of the queue, but skip any entry that matches
    // the participant who just spoke — otherwise a nudge (which both queues
    // the participant AND triggers an immediate response) would cause a
    // duplicate response from the chain loop.
    while (turnQueue.length > 0) {
      const candidate = turnQueue[0]
      turnQueue = turnQueue.slice(1)
      if (candidate !== turnState.lastSpeakerId) {
        nextParticipantId = candidate
        selectionReason = 'queue'
        break
      }
    }
    // Persist updated queue (even if we skipped entries)
    await repos.chats.update(chatId, { turnQueue: JSON.stringify(turnQueue) })
  }

  // Every present seat, user-driven ones included: their talkativeness has to
  // reach the draw below, and their archived state has to reach the filter.
  // One batched read serves both the selection and the name lookups after it.
  const charactersMap = await loadRoomCharacters(repos, freshChat.participants)

  // A human with no seat in the room: once every present character has
  // answered (or passed) since their last post, the floor is theirs. Their
  // posts never enter the rotation, so without this a room of two or more
  // characters cycled on to the depth cap on every message (the lone-character
  // case is bug 249, below). A queued nudge still runs.
  if (
    !nextParticipantId &&
    seatlessOperatorRoundAnswered({
      participants: freshChat.participants,
      impersonatingParticipantIds: freshChat.impersonatingParticipantIds,
      messages: messageEvents,
      archivedCharacterIds: new Set(
        [...charactersMap.values()].filter(c => c.archivedAt).map(c => c.id),
      ),
      neverPauseForUser: !!guards.neverPauseForUser,
    })
  ) {
    logger.info('[TurnOrchestrator] Every character has answered the operator; floor returns to them', {
      chatId,
      chainDepth,
    })
    return { chain: false, reason: 'user_turn' }
  }

  if (!nextParticipantId && selectionReason !== 'queue') {
    // Use turn selection algorithm
    // Draw the cycle's rotation if this turn starts one, so the whole chain —
    // and every other reader — follows one order instead of each re-rolling.
    turnState.cycleOrder = await resolveCycleOrder(repos, freshChat, charactersMap, turnState)

    const result = selectNextSpeaker(
      freshChat.participants,
      charactersMap,
      turnState,
      userParticipantId,
      freshChat.impersonatingParticipantIds
    )

    nextParticipantId = result.nextSpeakerId
    selectionReason = result.reason

    // A lone character's monologue is the selector's answer for "who could
    // speak next" (it has nobody else to alternate with), but it is not a
    // reason to keep CHAINING when a human is in the room: the character has
    // answered, and the floor goes back to the operator. Without this a
    // persona-less one-on-one chat ran the character to the depth cap on every
    // message (bug 249). A genuinely all-LLM chat keeps its monologue — the
    // all-LLM pause above governs it — and so does an autonomous room.
    if (
      loneCharacterHasAnswered({
        reason: selectionReason,
        nextSpeakerId: nextParticipantId,
        lastSpeakerId: turnState.lastSpeakerId,
        isAllLLM,
        userParticipantId,
        hasUserMessages: messageEvents.some(m => m.role === 'USER'),
        neverPauseForUser: !!guards.neverPauseForUser,
      })
    ) {
      logger.info('[TurnOrchestrator] Lone character has answered; floor returns to the operator', {
        chatId,
        chainDepth,
        participantId: nextParticipantId,
      })
      return { chain: false, reason: 'user_turn' }
    }
  }

  // No next speaker
  if (!nextParticipantId) {
    const mappedReason = selectionReason === 'cycle_complete' ? 'cycle_complete' as const
      : selectionReason === 'user_turn' ? 'user_turn' as const
      : 'no_next_speaker' as const
    return { chain: false, reason: mappedReason }
  }

  // Check if next speaker is user-controlled
  const nextParticipant = freshChat.participants.find(p => p.id === nextParticipantId)
  if (!nextParticipant) {
    logger.warn('[TurnOrchestrator] Next participant not found', { chatId, nextParticipantId })
    return { chain: false, reason: 'error' }
  }

  if (isUserDrivenSeat(nextParticipant, freshChat.impersonatingParticipantIds)) {
    // Surface which user character is "up" so the salon UI can label the
    // pause and offer a Skip button targeted at that participant. A seat the
    // human is impersonating (Bug 44 overlay — `controlledBy` still `'llm'`)
    // pauses the chain just like a genuine user seat, so the operator types
    // the character's line instead of the model generating it.
    const characterName = nextParticipant.characterId
      ? await seatNameInForce(freshChat, nextParticipantId, charactersMap.get(nextParticipant.characterId)?.name)
      : undefined
    return {
      chain: false,
      reason: 'user_turn',
      participantId: nextParticipantId,
      characterName,
    }
  }

  // Find character name for logging/events
  const characterName = (nextParticipant.characterId
    ? await seatNameInForce(freshChat, nextParticipantId, charactersMap.get(nextParticipant.characterId)?.name)
    : undefined) ?? 'Unknown'

  logger.info('[TurnOrchestrator] Chain decision: continue', {
    chatId,
    chainDepth,
    nextParticipantId,
    characterName,
    selectionReason,
  })

  return {
    chain: true,
    participantId: nextParticipantId,
    characterName,
    reason: 'continue',
    selectionReason: selectionReason === 'queue' ? 'queue' : 'algorithm',
  }
}

/**
 * The next speaker's name for the turn-start frame and the user-turn pause:
 * the seat's name in force (the outward door), else the character row's.
 * Read only for a seat holding a character, at a decision that names one.
 * Undefined when the disguises cannot be read: the name is only shown to the
 * operator and logged, so the chain goes on without one.
 */
async function seatNameInForce(
  chat: SpeakerNamesChat,
  participantId: string,
  fallback: string | undefined,
): Promise<string | undefined> {
  let inForce: string | undefined
  try {
    inForce = await nameOfSeatNow(chat, participantId)
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[TurnOrchestrator] Could not read the next speaker\'s name; the chain goes on without it', {
      chatId: chat.id,
      participantId,
      error: getErrorMessage(error),
    })
    return undefined
  }
  const name = inForce ?? fallback
  logger.debug('[TurnOrchestrator] Next speaker named by the seat in force', {
    chatId: chat.id,
    participantId,
    fromBook: name !== fallback,
  })
  return name
}

/**
 * Persist the last turn participant ID for turn state restoration on page reload
 */
export async function persistTurnParticipantId(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  participantId: string | null
): Promise<void> {
  try {
    await repos.chats.update(chatId, { lastTurnParticipantId: participantId })
  } catch (error) {
    logger.warn('[TurnOrchestrator] Failed to persist turn participant ID', {
      chatId,
      participantId,
      error: getErrorMessage(error),
    })
  }
}

export interface ExecuteTurnChainOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  initialResult: ProcessMessageResult
  initialContinueMode: boolean
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  processChainedMessage: (options: {
    continueMode: true
    respondingParticipantId: string
    /** How this speaker was chosen — threaded so the skip option is withheld for queue-popped (summoned) turns. */
    chainSelectionReason?: 'queue' | 'algorithm'
  }) => Promise<ProcessMessageResult>
  decideNextTurn?: typeof shouldChainNext
  persistTurnParticipant?: typeof persistTurnParticipantId
  /**
   * Autonomous-room flag passed through to `shouldChainNext` so the all-LLM
   * pause threshold is bypassed for the duration of the chain. The autonomous-
   * room runner is responsible for its own budget caps and lifecycle.
   */
  neverPauseForUser?: boolean
  /**
   * When true, skip the chain loop entirely. Used by an operator whisper,
   * whose target answers once and hands the floor back (bug 258), and by the
   * autonomous-room handler, which enqueues the next character turn as a
   * separate job so each turn is one job (buffered writes flush at job end →
   * `shouldChainNext` would otherwise see stale history and re-pick the
   * same speaker; per-turn budget checks would otherwise be bypassed for
   * up to 20 chain iterations).
   */
  singleTurn?: boolean
}

/** What a chain left behind, for the work that follows it once. */
export interface TurnChainOutcome {
  /** A character spoke, or used tools: the first one asked or any after it. */
  spoke: boolean
  /** What the after-turn work needs, from the last turn that saved a line. */
  housekeeping: ProcessMessageResult['sceneTrackingContext']
}

interface ChainRecord extends TurnChainOutcome {
  /** A line was saved, and no memory extraction has been queued since. */
  extractionOwed: boolean
}

function recordTurn(record: ChainRecord, result: ProcessMessageResult): void {
  if (!result.hasContent) return
  record.spoke = true
  if (!result.sceneTrackingContext) return
  record.housekeeping = result.sceneTrackingContext
  record.extractionOwed = result.memoryExtractionQueued !== true
}

/**
 * Continue multi-character turn chains inside a single SSE stream.
 *
 * The finalizer queues the turn's memory extraction when the line it saved is
 * the turn's last. It cannot know that when a pass follows, or the chain ends
 * on a stop, a yield, a cap or an error, so a chain that ends with a line not
 * yet covered queues it here, however it ended.
 */
export async function executeTurnChain(options: ExecuteTurnChainOptions): Promise<TurnChainOutcome> {
  const { repos, chatId, userId, initialResult } = options
  const record: ChainRecord = { spoke: false, housekeeping: undefined, extractionOwed: false }
  recordTurn(record, initialResult)
  try {
    await runChain(options, record)
  } finally {
    logger.debug('[TurnOrchestrator] Chain over', {
      chatId,
      spoke: record.spoke,
      extractionOwed: record.extractionOwed,
    })
    if (record.extractionOwed && record.housekeeping) {
      await triggerTurnMemoryExtraction(repos, {
        chatId,
        userId,
        connectionProfile: record.housekeeping.connectionProfile,
        chatSettings: record.housekeeping.memoryChatSettings,
      })
    }
  }
  return { spoke: record.spoke, housekeeping: record.housekeeping }
}

async function runChain({
  repos,
  chatId,
  userId,
  initialResult,
  initialContinueMode,
  controller,
  encoder,
  processChainedMessage,
  decideNextTurn = shouldChainNext,
  persistTurnParticipant = persistTurnParticipantId,
  neverPauseForUser = false,
  singleTurn = false,
}: ExecuteTurnChainOptions, record: ChainRecord): Promise<void> {
  // A skipped initial turn ("nothing to add") is NOT terminal — it advanced the
  // rotation via a Host turn-pass record, so the chain must continue to the next
  // speaker. Only a genuinely empty (no content, no skip) initial turn stops here.
  // The operator's hard stop ends the chain where it stands. The stop action
  // has already paused the room, so the close says so.
  if (initialResult.isMultiCharacter && isCurrentTurnStopped()) {
    await endChainOnStop(repos, chatId, controller, encoder, 0, persistTurnParticipant)
    return
  }

  if (!initialResult.isMultiCharacter || (!initialResult.hasContent && !initialResult.skipped && !initialResult.yielded)) {
    return
  }

  // A yield to the operator's raised hand ends the chain on the spot — the
  // floor is theirs — without pausing the room.
  if (initialResult.yielded) {
    await endChainOnYield(repos, chatId, controller, encoder, 0, persistTurnParticipant)
    return
  }

  // Single-turn callers (currently the autonomous-room handler) are
  // responsible for enqueueing the next turn themselves. Skip the chain loop
  // entirely so the buffered writes from this turn flush at job end before
  // the next speaker is picked. See `SendMessageOptions.singleTurn` for
  // background.
  if (singleTurn) {
    logger.info('[TurnOrchestrator] singleTurn: skipping chain loop', {
      chatId,
      userId,
    })
    return
  }

  // A paused chat stops here too — but never silently. The flag may have been
  // set by the Pause button, by the all-LLM threshold, or by the chain-error
  // handler below on an earlier turn, and the client's copy of it can be stale
  // (bug 123: a re-pause that fetched as paused→paused never reached the Salon,
  // so every later message got exactly one reply and no explanation). Emit the
  // same `paused` chain-complete a mid-chain pause decision would, so the client
  // refetches, reconciles its pause state, and can tell the user.
  if (initialResult.isPaused) {
    logger.info('[TurnOrchestrator] Chat paused, not chaining after initial turn', { chatId, userId })
    await persistTurnParticipant(repos, chatId, null)
    safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
      reason: 'paused',
      nextSpeakerId: null,
      chainDepth: 0,
      paused: true,
    }))
    return
  }

  // Turns mode: the first answer may already have closed the cycle (the
  // operator's post was the second-to-last turn of it).
  if (await endsTurnsRound(repos, chatId, initialResult)) {
    await endChainOnRoundComplete(repos, chatId, controller, encoder, 0, persistTurnParticipant)
    return
  }

  const chainStartTime = Date.now()
  let chainDepth = 0

  const effectiveUserParticipantId = initialResult.userParticipantId
    ?? (initialContinueMode ? null : '__user__')

  while (true) {
    const decision = await decideNextTurn(
      repos,
      chatId,
      effectiveUserParticipantId,
      chainDepth,
      chainStartTime,
      DEFAULT_CHAIN_CONFIG,
      { neverPauseForUser }
    )

    if (!decision.chain || !decision.participantId) {
      const finalNextSpeaker = decision.participantId || null
      await persistTurnParticipant(repos, chatId, finalNextSpeaker)

      safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
        reason: decision.reason as 'user_turn' | 'paused' | 'max_depth' | 'max_time' | 'error' | 'no_next_speaker' | 'cycle_complete',
        nextSpeakerId: finalNextSpeaker,
        chainDepth,
        paused: decision.reason === 'paused',
      }))
      break
    }

    chainDepth++

    safeEnqueue(controller, encodeTurnStartEvent(encoder, {
      participantId: decision.participantId,
      characterName: decision.characterName || 'Unknown',
      chainDepth,
    }))

    try {
      const chainResult = await processChainedMessage({
        continueMode: true,
        respondingParticipantId: decision.participantId,
        chainSelectionReason: decision.selectionReason,
      })
      recordTurn(record, chainResult)

      safeEnqueue(controller, encodeTurnCompleteEvent(encoder, {
        participantId: decision.participantId,
        messageId: chainResult.messageId || '',
        chainDepth,
        skipped: chainResult.skipped === true,
      }))

      if (isCurrentTurnStopped()) {
        await endChainOnStop(repos, chatId, controller, encoder, chainDepth, persistTurnParticipant)
        break
      }

      if (chainResult.yielded) {
        await endChainOnYield(repos, chatId, controller, encoder, chainDepth, persistTurnParticipant)
        break
      }

      if (await endsTurnsRound(repos, chatId, chainResult)) {
        await endChainOnRoundComplete(repos, chatId, controller, encoder, chainDepth, persistTurnParticipant)
        break
      }

      // A skipped turn advanced the rotation (Host turn-pass record) — fall
      // through to the next decideNextTurn iteration. Only a genuinely empty
      // response (no content, no skip) stops the chain.
      if (!chainResult.hasContent && !chainResult.skipped) {
        logger.info('[TurnOrchestrator] Chain stopped: empty response', { chatId, chainDepth, userId })
        await persistTurnParticipant(repos, chatId, null)
        safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
          reason: 'error',
          nextSpeakerId: null,
          chainDepth,
          // An empty reply stops the chain but does NOT pause the chat — the
          // next user message chains normally. Said explicitly so the client
          // never infers a pause from `reason: 'error'` alone.
          paused: false,
        }))
        break
      }
    } catch (chainError) {
      const failure = {
        characterName: decision.characterName ?? null,
        reason: publicErrorMessage(chainError),
      }
      logger.error('[TurnOrchestrator] Chain error, stopping', {
        chatId,
        chainDepth,
        userId,
        participantId: decision.participantId,
        characterName: failure.characterName,
        error: getErrorMessage(chainError),
      })

      // Safety stop: pause so a failing provider cannot be re-polled turn after
      // turn. The pause outlives this stream — the user lifts it with Resume —
      // so it must be announced (`paused: true`), not just recorded (bug 123).
      await repos.chats.update(chatId, { isPaused: true })
      await persistTurnParticipant(repos, chatId, null)
      safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
        reason: 'error',
        nextSpeakerId: null,
        chainDepth,
        paused: true,
        failure,
      }))
      break
    }
  }
}

/**
 * Turns mode: does this turn end the round? Only when it closed the cycle and
 * the chat is (still) in Turns mode — read fresh, so a mode change mid-chain
 * takes effect at the next cycle boundary.
 */
async function endsTurnsRound(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  result: ProcessMessageResult,
): Promise<boolean> {
  if (!result.closedCycle) return false
  try {
    const fresh = await repos.chats.findById(chatId)
    return fresh?.turnMode === 'turns' && fresh.isPaused !== true
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    // `shouldChainNext` reads the same row next, and ends the chain if it still cannot be read.
    logger.warn('[TurnOrchestrator] Could not read whether the round is over', { chatId, error: getErrorMessage(error) })
    return false
  }
}

/**
 * Turns mode: everyone present has spoken or passed once, so stop. Not a pause: the operator's next post, or
 * Next Round, runs the next cycle.
 */
async function endChainOnRoundComplete(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  chainDepth: number,
  persistTurnParticipant: typeof persistTurnParticipantId,
): Promise<void> {
  logger.info('[TurnOrchestrator] Turns mode: the round is complete, stopping', { chatId, chainDepth })
  await persistTurnParticipant(repos, chatId, null)
  safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
    reason: 'turn_complete',
    nextSpeakerId: null,
    chainDepth,
    paused: false,
  }))
}

/**
 * Close a chain because a character yielded to the operator's raised hand.
 * Not a pause: the operator's next message chains as usual.
 */
async function endChainOnYield(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  chainDepth: number,
  persistTurnParticipant: typeof persistTurnParticipantId,
): Promise<void> {
  logger.info('[TurnOrchestrator] Chain stopped: the floor was yielded to the operator', { chatId, chainDepth })
  await persistTurnParticipant(repos, chatId, null)
  safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
    reason: 'yielded',
    nextSpeakerId: null,
    chainDepth,
    paused: false,
  }))
}

/**
 * Close a chain the operator hard-stopped. The stop action paused the room
 * before it aborted the stream, so this is announced as a pause.
 */
async function endChainOnStop(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  chainDepth: number,
  persistTurnParticipant: typeof persistTurnParticipantId,
): Promise<void> {
  logger.info('[TurnOrchestrator] Chain stopped: the operator stopped the turn', { chatId, chainDepth })
  await persistTurnParticipant(repos, chatId, null)
  safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
    reason: 'stopped',
    nextSpeakerId: null,
    chainDepth,
    paused: true,
  }))
}
