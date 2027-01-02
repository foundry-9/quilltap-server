/**
 * Chat Message Orchestrator Service
 *
 * The Salon turn pipeline's entry points — a send (`handleSendMessage`), a
 * storyteller round (`handleStorytellerRun`) and a storyteller bid
 * (`runStorytellerBid`) — and `processMessage`, which builds and runs one
 * character's turn. Each phase of a turn lives in its own module; this file
 * calls them in the order a turn happens:
 *
 *   1. hold      — is the post answered at all?          (`turn-holds.service`)
 *   2. prepare   — responder, settings, routing, cast     (`turn-preparation.service`, …)
 *   3. record    — the operator's post                    (`operator-post.service`)
 *   4. tools     — the turn's tool slate                  (`turn-tools.service`)
 *   5. context   — recall, compression, the prompt        (`pre-compute`, `context-builder`)
 *   6. generate  — stream, tool loops, recovery           (`primary-stream`, `native-tool-loop`, `text-tool-loop`, `provider-failover`)
 *   7. settle    — reply, pass, yield, stop or empty      (`turn-outcome.service`)
 *
 * The stream itself (turn control, keep-alives, the error frame) is
 * `turn-stream.ts`; the chain after the first turn is `turn-orchestrator.service`.
 */

import { loadSeatNameTerms } from '@/lib/characters/outward/seat-names'
import { loadOutwardCast, seatViewer } from '@/lib/characters/outward'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { isWhisperableChat } from '@/lib/chat/turn-manager'
import { currentTurnStopSignal, hasRunToWaitFor, isCurrentTurnStopped, RUN_OPEN_CODE, RUN_OPEN_MESSAGE, takeRaisedHand, waitForEarlierTurns } from '@/lib/chat/turn-control'
import { collectAttachmentMimeTypes } from '@/lib/chat/image-transport-budget'
import { frameEstablishedFact } from '@/lib/chat/established-fact'
import { WHISPER_MARK, WHISPER_MARK_SHARED } from '@/lib/chat/context/whisper-privacy'
import { postHostNudgeAnnouncement } from '@/lib/services/host-notifications/writer'
import { z } from 'zod'
import { refusedFileIdsField } from '@/lib/schemas/stored-file-fields'

import { getRepositories } from '@/lib/repositories/factory'

import type { SendMessageOptions, ToolMessage, GeneratedImage, ProcessMessageResult, StreamingState } from './types'

import { isOperatorWhisperSend } from './whisper-send'
import {
  resolveRespondingParticipant,
  resolveOperatorFloor,
  loadAllParticipantData,
  getRoleplayTemplate,
} from './participant-resolver.service'
import {
  loadAndProcessFiles,
  buildMessageContext,
} from './context-builder.service'
import { collectTurnExtras, extractToolNames, spliceTurnExtras } from './turn-extras'
import {
  createTurnStatusEmitter,
  encodeFallbackInfo,
  encodeTurnStartEvent,
  encodeCarinaAnswerEvent,
  encodeErrorEvent,
  encodeHostAnnouncementEvent,
  encodePascalResultEvent,
  encodeChainCompleteEvent,
  encodeTurnCompleteEvent,
  encodeStorytellerRoundEvent,
  encodeStorytellerBidEvent,
  encodeRoundOpenEvent,
  encodeHandAskedEvent,
  safeEnqueue,
  type TurnStatusEmitter,
} from './streaming.service'
import { buildBidOffer, callForBid } from '@/lib/storyteller/bid-call'
import { buildBidSection, buildPlanSection } from '@/lib/storyteller/prompts'
import type { StorytellerBidCallOutcome, StorytellerBidOffer, StorytellerTurnContext } from '@/lib/storyteller/types'
import type { StorytellerOrder } from '@/lib/schemas/storyteller.types'
import { dryRepositories, runDry } from '@/lib/repositories/dry-scope'
import { sinkController, sharedStreamController } from '@/lib/storyteller/sse-tag'
import { seatedFrameEncoder } from '@/lib/chat/stream-frames'
import { finalizeMessageResponse, runStorytellerRoundHousekeeping } from './message-finalizer.service'
import { dispatchCourierTransport } from './courier-transport.service'
import { getConciergeState } from '@/lib/concierge/chat-override'
import { triggerAfterTurnsHousekeeping } from './memory-trigger.service'
import { recordToolRoom } from '@/lib/tools/tool-room-record'
import { postProsperoToolRoomNotice, postWindowSkipNotices } from '@/lib/services/prospero-notifications/writer'
import { ContextWindowExceededError, describeWindowOverflow, measureTurnFit, settleTurnFit, type TurnFit } from './turn-fit'
import { isContextWindowKnown, learnContextWindow } from '@/lib/llm/model-context-data'
import { profileParams } from '@/lib/llm/cheap-llm'
import { runPreContextPreCompute } from './pre-compute.service'
import { makePreservePartialOnError, runPrimaryStream } from './primary-stream.service'
import { toolWhisperContextFor } from './tool-whisper-context'
import { runNativeToolLoop } from './native-tool-loop.service'
import { resolveAgentModeSetting } from './agent-mode-resolver.service'
import { resolveUserIdentity } from './user-identity-resolver.service'
import { executeTurnChain } from './turn-orchestrator.service'
import { resolveMessageDangerState } from './danger-orchestrator.service'
import { attemptEmptyResponseRecovery } from './provider-failover.service'
import { describeStreamError, openTurnStream, newSubmissionLedger, type SubmissionLedger } from './turn-stream'
import { recordOperatorPost } from './operator-post.service'
import { releaseHeldAvatarRefreshes } from '@/lib/background-jobs/queue-service'
import { NoUsableKeyError } from '@/lib/llm/errors'
import { mayHaveStandIn } from '@/lib/llm/fallback'
import {
  finishHeldPost,
  maybePauseForUserSeatTurn,
  qualifiesForFairRotationCheck,
  resolveTurnHold,
  leaveFloorWithOperator,
} from './turn-holds.service'
import {
  reinjectProsperoContext,
  resolveContextCompressionSettings,
  resolveTurnApiKey,
  resolveTurnSkipOffer,
  selectTurnCheapLLM,
  spendFullContextRequest,
} from './turn-preparation.service'
import { buildTurnToolContext, resolveTurnToolSlate, runTurnTextToolPasses, type TurnToolSlate, type TurnToolSlateParams } from './turn-tools.service'
import { settleTurn } from './turn-outcome.service'
import { runOpening, waitForOpening } from '@/lib/chat/opening/run'
import { frameNarrator } from '@/lib/chat/opening/narrator-frames'
import { openBeforeSend } from './open-before-send'
import { finalizeScriptedOpener } from './message-finalizer.service'
import { processCharacterTemplates } from '@/lib/templates/processor'
import { DOC_REFERENCE_READ_TOOL } from '@/lib/chat/context/doc-references-section'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getErrorMessage } from '@/lib/error-utils'
import { noteClosedFileText, whileWritingLines } from '@/lib/process/closed-file-text'
import { turnDrewOnClosedFile } from './turn-transcript'
import { readOr } from '@/lib/database/repositories/read-or'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { publicErrorMessage } from '@/lib/public-error-text'
import { isCurrentRunStopped } from '@/lib/process/stoppable-runs'

const logger = createServiceLogger('ChatMessageOrchestrator')

/** What `buildMessageContext` built for a turn. */
type TurnBuiltContext = Awaited<ReturnType<typeof buildMessageContext>>['builtContext']

/**
 * Schema for pending tool results (user-initiated tool calls shown in composer)
 */
const pendingToolResultSchema = z.object({
  tool: z.string(),
  success: z.boolean(),
  result: z.string(),
  prompt: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
})

/**
 * Validation schema for send message
 * Content can be empty if there are pending tool results or file attachments
 */
export const sendMessageSchema = z.object({
  content: z.string().default(''),
  /**
   * Attached stored files, by link id (refactor 4.17 Phase 5). The routes
   * check each names a link before the turn starts; `fileIds` is refused.
   */
  linkIds: z.array(z.string()).optional(),
  ...refusedFileIdsField,
  /** Pending tool results to be saved as TOOL messages before the user message */
  pendingToolResults: z.array(pendingToolResultSchema).optional(),
  /** Target participant IDs for whisper messages */
  targetParticipantIds: z.array(z.string()).nullable().optional(),
  /** The user-controlled participant the human is "Speaking As" for this message */
  speakingAsParticipantId: z.uuid().nullable().optional(),
  /**
   * Post this line as established fact (the Salon's "Deus Ex Machina"): true
   * in the story, known to everyone. Public only, and it needs words.
   */
  isEstablishedFact: z.boolean().optional(),
}).superRefine((data, ctx) => {
  if (data.isEstablishedFact) {
    if (data.targetParticipantIds && data.targetParticipantIds.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'An established fact is public; it cannot be whispered',
        path: ['isEstablishedFact'],
      })
    }
    if (data.content.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'An established fact needs words',
        path: ['isEstablishedFact'],
      })
    }
  }
  if (data.content.trim().length === 0 &&
      (!data.linkIds || data.linkIds.length === 0) &&
      (!data.pendingToolResults || data.pendingToolResults.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Message must have content, attached files, or tool results',
    })
  }
})

/**
 * Validation schema for continue mode (nudge action)
 */
export const continueMessageSchema = z.object({
  continueMode: z.literal(true),
  respondingParticipantId: z.uuid().optional(),
  /** The user-controlled participant the human is "Speaking As" (for context/identity) */
  speakingAsParticipantId: z.uuid().nullable().optional(),
  /**
   * Nudge: the human explicitly summoned this character (Nudge button). When
   * true, the "nothing to add" skip option is withheld for this turn.
   */
  nudge: z.boolean().optional(),
  /**
   * Open the chat: run its opening (the Green Room, the staff's posts, the
   * greeting) on this stream. See `SendMessageOptions.opening`.
   */
  opening: z.boolean().optional(),
})

/**
 * Handle sending a message and streaming the response
 */
export async function handleSendMessage(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  options: SendMessageOptions
): Promise<ReadableStream<Uint8Array>> {
  if (options.opening && options.continueMode) {
    return openChatStream(repos, chatId, userId, options)
  }

  // The whole stream — first turn, chain, post-chain triggers — runs under one
  // turn-control handle (openTurnStream), so the operator's Stop and raised
  // hand reach every turn it carries.
  return openTurnStream(chatId, async (controller, encoder, ledger) => {
    // A chat still opening finishes first: its greeting is the first line.
    await waitForOpening(chatId)
    // A chat never opened (an API client that casts and sends without
    // `?action=open`, or a send that beats the Salon's mount) opens now, before
    // the turn — dressed, packed and briefed, but without a greeting: the
    // operator's line is the first one (#185).
    await openBeforeSend(repos, chatId, userId, frameNarrator(controller, encoder))
    const isWhisper = isOperatorWhisperSend(options)
    if (isWhisper) {
      const waitedOn = await waitForEarlierTurns(chatId)
      logger.debug('[Orchestrator] Whisper send: single reply, no chain', { chatId, waitedOn })
    }

    const result = await processMessage(repos, chatId, userId, options, controller, encoder, ledger)

    // Storyteller: the post is recorded; open a round of bids instead of a
    // reply. The stream carries the bids as they land and ends with
    // `roundOpen`; the operator's choice comes back on its own request.
    if (result.storytellerHold) {
      await openRoundOnSend({ chatId, userId, hold: result.storytellerHold, controller, encoder })
      return
    }

    // Storyteller mode never chains: a nudge (or Continue) runs one turn, with
    // no ceiling, and the floor returns to the operator.
    const storytellerSingleTurn = options.continueMode === true
      && options.neverPauseForUser !== true
      && await holdsForStoryteller(repos, chatId)

    const chain = await executeTurnChain({
      repos,
      chatId,
      userId,
      initialResult: result,
      initialContinueMode: options.continueMode === true,
      controller,
      encoder,
      processChainedMessage: (chainOptions) => processMessage(
        repos,
        chatId,
        userId,
        // Autonomous-room chain turns inherit the same flags as the initial call.
        {
          ...chainOptions,
          neverPauseForUser: options.neverPauseForUser,
          suppressAutomaticImages: options.suppressAutomaticImages,
          singleTurn: options.singleTurn,
          autonomousContextCap: options.autonomousContextCap,
        },
        controller,
        encoder,
        ledger
      ),
      neverPauseForUser: options.neverPauseForUser === true,
      // A whisper's target answers once; the floor then goes back to the
      // operator (bug 258).
      singleTurn: options.singleTurn === true || isWhisper || storytellerSingleTurn,
    })

    // Background tasks this stream ran in this process (compression, the
    // turn's own cheap calls) and could not send for size: told once (#772).
    await postWindowSkipNotices()

    // Once after the first turn and any chain: scene tracking and the
    // Scriptorium render, when a character actually spoke — the first one asked
    // may have passed, and another spoken after it.
    if (chain.spoke) {
      await triggerAfterTurnsHousekeeping(repos, {
        chatId,
        userId,
        sceneTracking: chain.housekeeping,
      })
    }
  })
}

/**
 * Whether the floor returns to the operator after the one turn just run. Asked
 * of the chat as it is now. When it cannot be read, or has gone, it does: the
 * reply is saved, and a chain in Storyteller mode would speak uninvited.
 */
async function holdsForStoryteller(repos: ReturnType<typeof getRepositories>, chatId: string): Promise<boolean> {
  try {
    const chat = await repos.chats.findById(chatId)
    return !chat || chat.turnMode === 'storyteller'
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[Orchestrator] Could not read whether the chat is in Storyteller mode; no chain follows', {
      chatId,
      error: getErrorMessage(error),
    })
    return true
  }
}

/**
 * Open a chat on a Salon stream: the opening's phases narrated as `greenRoom`
 * frames, then (for a Salon chat) the greeting as a single continue-mode turn
 * with `purpose: 'opening'` — the participant resolver draws the speaker and
 * the finalizer records them. Runs under the stream's turn-control handle, so
 * the Salon's Stop reaches it and a send made meanwhile waits for it. Always
 * closes with a `chainComplete`, so the Salon settles whether or not anyone
 * spoke.
 *
 * A greeting that fails does not undo the opening (every phase fails soft),
 * but it is told: the reason goes into the Green Room at once, and an error
 * frame follows once the opening is recorded as done. Not before: the Salon
 * stops reading at an error frame and reads the chat again.
 */
function openChatStream(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  options: SendMessageOptions,
): ReadableStream<Uint8Array> {
  return openTurnStream(chatId, async (controller, encoder, ledger) => {
    const greetingOptions: SendMessageOptions = {
      continueMode: true,
      purpose: 'opening',
      speakingAsParticipantId: options.speakingAsParticipantId,
      browserUserAgent: options.browserUserAgent,
    }
    const narrator = frameNarrator(controller, encoder)
    let opener: ProcessMessageResult | null = null
    let greetingFailure: { error: unknown } | null = null
    const greet = async () => {
      const result = await processMessage(repos, chatId, userId, greetingOptions, controller, encoder, ledger)
      opener = result
      // One opener: the chain does not run on from the greeting.
      await executeTurnChain({
        repos,
        chatId,
        userId,
        initialResult: result,
        initialContinueMode: true,
        controller,
        encoder,
        processChainedMessage: (chainOptions) => processMessage(repos, chatId, userId, chainOptions, controller, encoder, ledger),
        singleTurn: true,
      })
    }
    await runOpening({
      repos,
      chatId,
      userId,
      trigger: 'open',
      narrator,
      greet: async () => {
        try {
          await greet()
        } catch (error) {
          // The operator's Stop, or a lock: nothing went wrong.
          if (isCurrentTurnStopped() || isCurrentRunStopped()) throw error
          greetingFailure = { error }
          logger.warn('[Orchestrator] The greeting failed; the opening finishes without it', {
            chatId,
            error: getErrorMessage(error),
          })
          narrator.log(`The opening line has missed its cue, alas: ${publicErrorMessage(error, 'no reason was given')}`, 'error')
        }
      },
    })
    const spoken = opener as ProcessMessageResult | null
    if (spoken?.hasContent) {
      await triggerAfterTurnsHousekeeping(repos, { chatId, userId, sceneTracking: spoken.sceneTrackingContext })
    }
    const failed = greetingFailure as { error: unknown } | null
    if (failed) {
      const { errorType, errorMessage } = describeStreamError(failed.error)
      logger.debug('[Orchestrator] Telling the client the greeting failed', { chatId, errorType })
      safeEnqueue(controller, encodeErrorEvent(encoder, 'The opening line could not be coaxed onto the stage', errorType, errorMessage))
    }
    safeEnqueue(controller, encodeChainCompleteEvent(encoder, { reason: 'user_turn', nextSpeakerId: null, chainDepth: 0 }))
  }, { opening: true })
}

/**
 * Storyteller: open a round for a recorded operator post, streaming the board
 * as it fills. An `@Name:` post opens none — it was answered already.
 */
async function openRoundOnSend(params: {
  chatId: string
  userId: string
  hold: NonNullable<ProcessMessageResult['storytellerHold']>
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
}): Promise<void> {
  const { chatId, userId, hold, controller, encoder } = params
  if (hold.carina) {
    logger.debug('[Storyteller] Carina query — no round opens', { chatId })
    safeEnqueue(controller, encodeChainCompleteEvent(encoder, { reason: 'user_turn', nextSpeakerId: null, chainDepth: 0 }))
    return
  }
  const { openStorytellerRound } = await import('@/lib/storyteller/round.service')
  let roundId: string | null = null
  const round = await openStorytellerRound({
    chatId,
    userId,
    triggerMessageId: hold.triggerMessageId,
    onRound: (opened) => {
      roundId = opened.id
      safeEnqueue(controller, encodeStorytellerRoundEvent(encoder, opened))
    },
    // Late bids (after the board timeout) find the stream closed; safeEnqueue
    // drops them and the board hears of them through realtime instead.
    onBid: (bid) => {
      if (roundId) safeEnqueue(controller, encodeStorytellerBidEvent(encoder, { roundId, bid }))
    },
  })
  safeEnqueue(controller, encodeRoundOpenEvent(encoder, { roundId: round.id }))
  safeEnqueue(controller, encodeChainCompleteEvent(encoder, { reason: 'round_open', nextSpeakerId: null, chainDepth: 0 }))
}

/**
 * Storyteller: build one seat's BID — the same context a turn would see, the
 * bid section trailing, one call with tools offered and none callable — inside
 * a dry scope, so nothing the build touches is written: no staff whisper, no
 * recall stamp, no consumed inform or raised hand. Only the LLM log row lands.
 */
export async function runStorytellerBid(params: {
  chatId: string
  userId: string
  participantId: string
  roundId: string
}): Promise<StorytellerBidCallOutcome> {
  const { chatId, userId, participantId, roundId } = params
  return runDry(`storyteller-bid:${participantId}`, async () => {
    try {
      const result = await processMessage(
        getRepositories(),
        chatId,
        userId,
        { continueMode: true, respondingParticipantId: participantId, storytellerBid: { roundId } },
        sinkController(),
        new TextEncoder(),
        newSubmissionLedger()
      )
      return result.bid ?? { ok: false, reason: 'The bid could not be built' }
    } catch (error) {
      const reason = getErrorMessage(error)
      logger.warn('[Storyteller] Bid build failed', { chatId, participantId, roundId, error: reason })
      return { ok: false, reason }
    }
  })
}

/**
 * Storyteller: run the operator's selection for an open round, as an SSE
 * stream in the Salon's chain dialect — a `turnStart` (depth ≥ 1) before each
 * speaker, a `turnComplete` after, one `chainComplete` at the end. "All at
 * once" Simple / Lookup turns share the stream concurrently, each frame tagged
 * with its participant (`concurrent: true`). Validation happens before the
 * stream exists, so a bad selection is an ordinary 4xx.
 */
export async function handleStorytellerRun(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  request: { roundId: string; participantIds: string[]; order: StorytellerOrder; keepOrder?: boolean }
): Promise<ReadableStream<Uint8Array>> {
  const { planStorytellerRun, runStorytellerRound, StorytellerRoundError } = await import('@/lib/storyteller/round.service')
  const { round, turns } = await planStorytellerRun({ chatId, ...request })
  if (hasRunToWaitFor(chatId)) throw new StorytellerRoundError(RUN_OPEN_MESSAGE, 409, RUN_OPEN_CODE)

  return openTurnStream(chatId, async (controller, encoder, ledger) => {
    const outcome = await runStorytellerRound({
      chatId,
      round,
      turns,
      order: request.order,
      runTurn: async (turn, storyteller) => {
        // A concurrent turn shares the stream: its frames carry its seat, and
        // its finishing must not close the stream the others still write to.
        const result = await processMessage(
          repos,
          chatId,
          userId,
          { continueMode: true, respondingParticipantId: turn.participantId, storyteller },
          turn.concurrent ? sharedStreamController(controller) : controller,
          turn.concurrent ? seatedFrameEncoder(turn.participantId) : encoder,
          ledger
        )
        return {
          spoke: result.hasContent && !result.skipped,
          yielded: result.yielded === true,
          messageId: result.messageId,
          sceneTrackingContext: result.sceneTrackingContext,
        }
      },
      onTurnStart: (turn, depth) => {
        if (turn.concurrent) return
        safeEnqueue(controller, encodeTurnStartEvent(encoder, {
          participantId: turn.participantId,
          characterName: turn.characterName,
          chainDepth: depth,
        }))
      },
      onTurnEnd: (turn, depth, result) => {
        if (turn.concurrent) return
        safeEnqueue(controller, encodeTurnCompleteEvent(encoder, {
          participantId: turn.participantId,
          messageId: result.messageId ?? '',
          chainDepth: depth,
          skipped: !result.spoke || undefined,
        }))
      },
    })

    // Once for the whole round: memory extraction, the summary fold (and its
    // title check), danger classification, scene tracking and the Scriptorium
    // render. Every trigger enqueues and none throws. The last speaker may have
    // passed or failed: what was said before is still owed the work.
    const tracking = outcome.housekeeping
    if (tracking) {
      await runStorytellerRoundHousekeeping(repos, {
        chatId,
        userId,
        connectionProfile: tracking.connectionProfile,
        memoryChatSettings: tracking.memoryChatSettings,
      })
    }
    if (outcome.spoke) {
      await triggerAfterTurnsHousekeeping(repos, { chatId, userId, sceneTracking: tracking })
    }

    safeEnqueue(controller, encodeChainCompleteEvent(encoder, outcome.ended === 'stopped'
      ? { reason: 'stopped', nextSpeakerId: null, chainDepth: turns.length, paused: true }
      : outcome.ended === 'yielded'
        ? { reason: 'yielded', nextSpeakerId: null, chainDepth: turns.length }
        : { reason: 'user_turn', nextSpeakerId: null, chainDepth: turns.length }))
  })
}

/**
 * One character's turn, or a held post: {@link buildAndRunTurn} in a scope of its own,
 * so that the lines written after it read a file closed to embedding are marked, and
 * those of another character's turn, before, after or beside it, are not by that.
 */
function processMessage(...turn: Parameters<typeof buildAndRunTurn>): Promise<ProcessMessageResult> {
  return whileWritingLines(() => buildAndRunTurn(...turn))
}

/**
 * Build and run one character's turn — or, when the post is held, record it
 * and stop before any character is asked.
 */
async function buildAndRunTurn(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  options: SendMessageOptions,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  ledger: SubmissionLedger
): Promise<ProcessMessageResult> {
  const isContinueMode = options.continueMode === true
  // A storyteller bid: a dry, plan-only build for one seat (see runStorytellerBid).
  const isBid = !!options.storytellerBid
  const storytellerTurn = options.storyteller

  // Initial status — user sees this immediately after sending
  createTurnStatusEmitter(controller, encoder)('initializing', 'Loading chat...')

  const chat = await repos.chats.findById(chatId)
  if (!chat) {
    throw new Error('Chat not found')
  }

  // A turn is triggered — by the operator's post or a character's voice. The
  // avatar refreshes that wardrobe and Inventory changes held since the last
  // one start now, together. A bid is only a plan, not a turn.
  if (!isBid) {
    await releaseHeldAvatarRefreshes(chatId)
  }

  // ==========================================================================
  // 1. Hold — is this post answered at all?
  // ==========================================================================
  const hold = resolveTurnHold(chat, options)
  if (hold) {
    logger.info('[Orchestrator] Recording the operator post without a reply', {
      chatId,
      userId,
      hold,
      hasContent: !!options.content,
      attachmentCount: options.fileIds?.length ?? 0,
    })
  }

  // The human's "Speaking As" selection: an explicit per-turn override from the
  // composer takes precedence over the persisted chat field (avoids a read-back
  // race where the set-active-speaker write hasn't landed yet).
  const speakingAsParticipantId = options.speakingAsParticipantId ?? chat.activeTypingParticipantId ?? null

  if (qualifiesForFairRotationCheck(chat, options, hold)) {
    const pauseResult = await maybePauseForUserSeatTurn({
      repos, chatId, chat, userId, options, speakingAsParticipantId, ledger, controller, encoder,
    })
    if (pauseResult) return pauseResult
  }

  // ==========================================================================
  // 2. Prepare — who answers, on what, with which settings
  // ==========================================================================
  // A whisper's target answers it (not the default first character).
  const respondingId = options.respondingParticipantId
    || (options.targetParticipantIds?.length ? options.targetParticipantIds[0] : undefined)

  // The model answers only as a seat it voices. When the seat named is one the
  // operator plays, or nobody is named and they play every character present,
  // the post is recorded and the turn ends here (#672). A storyteller bid or
  // turn is for a seat the round's own invitation drew.
  const operatorFloor = !isBid && !storytellerTurn ? resolveOperatorFloor(chat, respondingId) : null
  if (operatorFloor) {
    return leaveFloorWithOperator({
      repos, chatId, chat, userId, options, speakingAsParticipantId, hold,
      floor: operatorFloor, ledger, controller, encoder,
    })
  }

  const {
    characterParticipant,
    character,
    connectionProfile,
    apiKey: rawApiKey,
    apiKeyFailure,
    imageProfileId,
    userParticipant,
    userParticipantId,
    isMultiCharacter,
  } = await resolveRespondingParticipant(
    repos,
    chat,
    respondingId,
    isContinueMode,
    speakingAsParticipantId
  )
  // The seat's own name handling through the outward door: the name the room
  // knows it by now (frames, the Host's nudge) and the names it answers to.
  const seatTerms = await loadSeatNameTerms(chat, characterParticipant.id)
  const shownName = seatTerms?.anchorName ?? character.name
  const status = createTurnStatusEmitter(controller, encoder, { id: character.id, name: shownName })

  // Tell the client which participant is actually responding before any
  // content arrives, so the streaming bubble's avatar/name is the server's
  // choice rather than the client's guess. Chained turns 2+ get the same event
  // from the turn orchestrator.
  safeEnqueue(controller, encodeTurnStartEvent(encoder, {
    participantId: characterParticipant.id,
    characterName: shownName,
    chainDepth: 0,
  }))
  status('resolving', `Setting up ${shownName}...`)

  // Nudge (the human summoned this voice): the Host announces the invitation
  // so it persists in the transcript. The `nudge` flag rides only on the
  // summoned request, never on the chained turns that follow.
  if (isContinueMode && options.nudge === true) {
    const nudgeMessage = await postHostNudgeAnnouncement({
      chatId,
      characterName: shownName,
      participantId: characterParticipant.id,
    })
    if (nudgeMessage) {
      safeEnqueue(controller, encodeHostAnnouncementEvent(encoder, nudgeMessage))
    }
  }

  const { apiKey, failure: responderKeyFailure } = resolveTurnApiKey(connectionProfile, rawApiKey, apiKeyFailure)

  // User identity: user-controlled character in chat → sole user-controlled
  // character → user profile → "User".
  const resolvedIdentity = await resolveUserIdentity(repos, userId, chat, speakingAsParticipantId)
  const userCharacter = { name: resolvedIdentity.name, description: resolvedIdentity.description }

  const chatSettings = await getInstanceSettings()
  const { projectId } = chat
  const project = projectId
    ? await readOr(null, () => repos.projects.findById(projectId), 'the turn goes on without the settings and the briefing of its project')
    : null

  // The opener with a scripted first message says it, templated, instead of
  // asking the model — posted through the finalizer's own tail so the two
  // kinds of opener leave the same state behind.
  const isOpening = options.purpose === 'opening'
  // A seat that arrives in disguise composes its opener: author text in the
  // character's own voice would name them (D44).
  const arrivesDisguised = isOpening && !!seatTerms && seatTerms.anchorName !== character.name
  const scriptedOpener = isOpening && !hold && !arrivesDisguised && character.firstMessage?.trim()
    ? processCharacterTemplates({
        character,
        userCharacter: { name: userCharacter.name, description: userCharacter.description },
        scenario: chat.scenarioText ?? null,
      }).firstMessage.trim()
    : ''
  if (scriptedOpener) {
    logger.info('[Orchestrator] Opening with the character\'s scripted first message', {
      chatId,
      characterId: character.id,
      participantId: characterParticipant.id,
    })
    return finalizeScriptedOpener({
      repos,
      chatId,
      userId,
      chat,
      character,
      characterParticipant,
      userParticipantId,
      isMultiCharacter,
      content: scriptedOpener,
      connectionProfile,
      chatSettings,
      participantCharacters: isMultiCharacter
        ? (await loadAllParticipantData(repos, chat, character)).participantCharacters
        : new Map(),
      controller,
      encoder,
    })
  }

  const agentMode = resolveAgentModeSetting(chat, project, character, chatSettings)
  // A new user message starts the agent's turn count over.
  if (!isContinueMode && agentMode.enabled) {
    await repos.chats.update(chatId, { agentTurnCount: 0 })
  }

  const { cheapLLMSelection, allProfiles } = await selectTurnCheapLLM({ repos, userId, chatSettings, connectionProfile })

  const dangerState = await resolveMessageDangerState({
    repos,
    chatId,
    userId,
    chat,
    chatSettings,
    character,
    isContinueMode,
    content: options.content,
    cheapLLMSelection,
    connectionProfile,
    apiKey,
    controller,
    encoder,
  })
  const { dangerFlags, conciergePolicy } = dangerState

  // The profile this turn runs on has no key to send; the Concierge's desk
  // brings its own. Its stand-ins are asked where a call fails
  // (`runPrimaryStream`). With none to ask, or for a bid, which asks none, the
  // turn is refused here, before the post is recorded or anything is spent.
  const keyFailure = dangerState.effectiveProfile.id === connectionProfile.id ? responderKeyFailure : null
  if (keyFailure && !hold) {
    const goesOn = !isBid && mayHaveStandIn(connectionProfile)
    logger.info('[Orchestrator] The responder\'s profile has no API key to send', {
      chatId, profileId: connectionProfile.id, goesOn,
    })
    if (!goesOn) throw new NoUsableKeyError(keyFailure)
  }

  const bypassCompression = await spendFullContextRequest(repos, chat, hold !== null)
  const contextCompressionSettings = resolveContextCompressionSettings(chatSettings)
  const compressionEnabled = !!(contextCompressionSettings.enabled && cheapLLMSelection && !bypassCompression)
  // Flagged by the pre-screen, or headed straight for the uncensored desk on an
  // Unmoderated chat (which writes no per-message flags): either way the
  // failover service reads an empty body as a refusal and clears stand-ins for
  // the content.
  const contentTreatedAsDangerous = (dangerFlags?.length ?? 0) > 0 || dangerState.routedDirect

  // Mutable streaming state — threaded through failover and finalization by reference
  const streamingState: StreamingState = {
    fullResponse: '',
    effectiveProfile: dangerState.effectiveProfile,
    effectiveApiKey: dangerState.effectiveApiKey,
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    rawResponse: null,
    thoughtSignature: undefined,
    reasoningContent: undefined,
    hasStartedStreaming: false,
    // The route trail starts empty and is written only by route-trail.ts.
    routeFailures: [],
    // The Concierge's *pre-call* reroute swapped the profile before anything
    // was tried, so the original gets no row — but the profile now holding the
    // turn was sent by the Concierge, and the trail should say so if it in turn
    // fails and an understudy answers.
    routeVia: dangerState.effectiveProfile.id !== connectionProfile.id ? 'concierge' : 'primary',
  }

  const roleplayTemplate = await getRoleplayTemplate(repos, chat)
  const imageProfile = imageProfileId
    ? await readOr(null, () => repos.imageProfiles.findById(imageProfileId), 'the turn goes on without its picture tool')
    : null
  const participantCharacters = isMultiCharacter
    ? (await loadAllParticipantData(repos, chat, character)).participantCharacters
    : new Map()

  // The chat as it stands: of a regenerated reply, only the newest version.
  const existingMessages = withoutSupersededSwipes(await repos.chats.getMessages(chatId))
  // With no post of its own this goes on with the turn that stands there. A line of it
  // that drew on a file closed to embedding is in this character's context.
  const goesOnWithMarkedTurn = turnDrewOnClosedFile(existingMessages, chat)
  if (isContinueMode && goesOnWithMarkedTurn) noteClosedFileText()

  // The names this seat answers to, through the outward door: who counts as
  // having addressed it. The other seats' names come too, so a name that is
  // theirs is not read as this seat's.
  const addressTerms = isMultiCharacter ? seatTerms?.ownTerms ?? null : null
  const turnSkip = resolveTurnSkipOffer({
    chat,
    existingMessages,
    character,
    characterParticipant,
    addressTerms,
    otherSeats: isMultiCharacter ? seatTerms?.others ?? null : null,
    isStorytellerTurn: !!storytellerTurn,
    isBid,
    // A voice the operator summoned, or the chat's first line, is not offered a pass.
    summoned: options.nudge === true || options.chainSelectionReason === 'queue' || isOpening,
  })

  // Raised hand: the first LLM-voiced turn built after the operator raised a
  // hand is asked whether to yield. Taking the hand consumes it, so a decline
  // lowers it and nobody after is asked. A held post builds no reply to ask
  // in, and a bid is not a turn: neither takes the hand.
  const offerYield = characterParticipant.controlledBy !== 'user'
    && !hold
    && !isBid
    && takeRaisedHand()
  if (offerYield) {
    logger.info('[TurnYield] Asking the next speaker whether to yield to the raised hand', {
      chatId,
      characterId: character.id,
      participantId: characterParticipant.id,
    })
    safeEnqueue(controller, encodeHandAskedEvent(encoder, {
      participantId: characterParticipant.id,
      characterName: shownName,
    }))
  }

  if (!hold && !isBid) {
    await reinjectProsperoContext({
      chatId,
      project,
      existingMessages,
      reinjectInterval: contextCompressionSettings.projectContextReinjectInterval ?? 5,
      // Concurrent storyteller turns share one message count: the group's
      // first posts the public briefing, and the rest only their own whispers.
      concurrentFollower: !!storytellerTurn?.concurrentFollower,
      character,
      characterParticipant,
    })
  }

  if (options.fileIds && options.fileIds.length > 0) {
    status('processing_files', 'Processing attachments...')
  }
  const fileProcessing = await loadAndProcessFiles(repos, chatId, userId, connectionProfile, options.fileIds)

  // ==========================================================================
  // 3. Record — the operator's post (nothing to record in continue mode)
  // ==========================================================================
  const content = isContinueMode ? '' : (options.content ?? '')
  const { userMessageId } = isContinueMode
    ? { userMessageId: null }
    : await recordOperatorPost({
        repos,
        chatId,
        userId,
        chat,
        chatSettings,
        content,
        fileIds: options.fileIds,
        attachedFiles: fileProcessing.attachedFiles,
        pendingToolResults: options.pendingToolResults,
        targetParticipantIds: options.targetParticipantIds,
        isEstablishedFact: options.isEstablishedFact,
        poster: { participant: userParticipant, participantId: userParticipantId },
        dangerFlags,
        context: existingMessages,
        ledger,
        controller,
        encoder,
        status,
      })
  if (!userMessageId && goesOnWithMarkedTurn) noteClosedFileText()
  logger.debug('[Orchestrator] Asked whether the turn has read a file closed to embedding', {
    chatId, newTurn: userMessageId !== null, goesOnWithMarkedTurn,
  })

  // Everything above belongs to the message the operator just wrote;
  // everything below to a character's turn, which a held post grants none.
  // Stop here, before a single token is spent on tools, context or the model.
  if (hold) {
    return finishHeldPost({
      repos,
      chatId,
      hold,
      isMultiCharacter,
      userMessageId,
      userParticipantId,
      content,
      controller,
      encoder,
    })
  }

  // ==========================================================================
  // 4. Tools — the slate this character holds this turn
  // ==========================================================================
  // Tools are always sent with every LLM prompt to ensure consistent availability.
  status('loading_tools', `Loading tools for ${shownName}...`)
  // Everything from here on is planned against the model's window. One that
  // only an Ollama server knows is asked for now, not guessed at.
  await learnContextWindow(streamingState.effectiveProfile.provider, streamingState.effectiveProfile.modelName, streamingState.effectiveProfile, currentTurnStopSignal())
  const slateParams: TurnToolSlateParams = {
    repos,
    chat,
    userId,
    chatSettings,
    character,
    profile: streamingState.effectiveProfile,
    apiKey: streamingState.effectiveApiKey,
    imageProfileId,
    imageProfile,
    compressionEnabled,
    offerSubmitFinalResponse: agentMode.enabled && agentMode.flavor === 'research',
    offerWhisper: isWhisperableChat(chat.participants),
    storytellerCeiling: storytellerTurn?.effectCeiling,
  }
  // Reassigned once if the provider refuses native tools (the text-tool retry below).
  let slate = await resolveTurnToolSlate(slateParams)
  if (slate.withheldForBudget.length > 0) {
    status(
      'warning',
      `${streamingState.effectiveProfile.modelName} has a small context window, so ${shownName} holds ${slate.tools.length} of ${slate.tools.length + slate.withheldForBudget.length} tools this turn.`
    )
  }
  const isEffectiveCourier = streamingState.effectiveProfile.transport === 'courier'

  // ==========================================================================
  // 5. Context — recall, compression, the prompt
  // ==========================================================================
  const modelParams = profileParams(streamingState.effectiveProfile) ?? {}

  // Characters present this turn: the responder plus every other character
  // participant (participantCharacters is empty in single-character chats).
  // Memories ABOUT a present character get the participant-aware boost.
  // Read through the outward door as this seat knows the room: a disguise it
  // is not in on brings a name and no id, so its wearer's hidden presence
  // triggers nothing.
  const seatCast = isMultiCharacter
    ? await loadOutwardCast(chat, seatViewer(characterParticipant.id), { characters: participantCharacters })
    : null
  const presentSeats = seatCast?.present().filter(s => s.participant.id !== characterParticipant.id) ?? []
  const presentAboutCharacterIds = Array.from(
    new Set(
      [character.id, ...presentSeats.map(s => s.outward.knownCharacterId)].filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  )
  const presentParticipantNames = [character.name, ...presentSeats.map(s => s.outward.name)]
    .filter((name): name is string => typeof name === 'string' && name.length > 0)

  const { cachedCompressionResponse, preRecall, stopKeepAlive } = await runPreContextPreCompute({
    chatId,
    userId,
    chat,
    character,
    characterParticipant,
    isMultiCharacter,
    presentAboutCharacterIds,
    presentParticipantNames,
    isContinueMode,
    content,
    existingMessages,
    compressionEnabled,
    bypassCompression,
    cheapLLMSelection,
    conciergePolicy,
    allProfiles,
    controller,
    encoder,
  })

  // Everything this turn adds to the payload *after* the context is built —
  // the tool schemas and the agent-mode / tool-change system messages —
  // measured now, so the builder holds room for them. The same strings are
  // spliced in below.
  const turnExtrasFor = (forSlate: TurnToolSlate) => collectTurnExtras({
    tools: forSlate.actualTools,
    agentMode,
    toolSettingsChanged: forSlate.toolSettingsChanged,
    provider: streamingState.effectiveProfile.provider,
  })
  let turnExtras = turnExtrasFor(slate)

  const { bidOffer, storytellerSection } = buildStorytellerSection({
    chatId,
    isBid,
    storytellerTurn,
    slate,
    character,
    characterParticipant,
  })

  status('gathering', 'Gathering memories and context...')
  // The prompt for a slate: built once, and once more (dry) for the text-tool retry.
  const messageContextFor = (
    forSlate: TurnToolSlate,
    extras: ReturnType<typeof collectTurnExtras>,
    rebuild?: { repos: ReturnType<typeof getRepositories>; transcript: TurnBuiltContext['transcript'] },
  ) => buildMessageContext(
    {
      repos: rebuild?.repos ?? repos,
      transcript: rebuild?.transcript,
      userId,
      chat,
      character,
      characterParticipant,
      connectionProfile: streamingState.effectiveProfile,
      userCharacter,
      isMultiCharacter,
      participantCharacters,
      roleplayTemplate,
      chatSettings: chatSettings ? {
        cheapLLMSettings: chatSettings.cheapLLMSettings ? {} : undefined,
        defaultTimestampConfig: chatSettings.defaultTimestampConfig,
      } : null,
      toolInstructions: forSlate.toolInstructions,
      whisperToolOffered: forSlate.toolOffer.kind === 'offered' && forSlate.toolOffer.names.has('whisper'),
      // A `#` document reference is a note to a seat that can open the
      // document itself, and the document handed over to one that cannot.
      docReadOffered: forSlate.toolOffer.kind === 'offered' && forSlate.toolOffer.names.has(DOC_REFERENCE_READ_TOOL),
      // The operator's words as typed: references are read from these, never
      // from an attached file's inlined text.
      newUserContent: isContinueMode ? undefined : content,
      // An established fact reaches the model framed, exactly as the stored
      // row will read from history on every later turn.
      // A whisper to this character carries the private mark, as the stored
      // row will in history on every later turn (whisper-privacy.ts).
      newUserMessage: isContinueMode
        ? undefined
        : fileProcessing.messageContentPrefix
          + (options.isEstablishedFact && content
            ? frameEstablishedFact(content, { kind: 'seat', voice: 'plain' })
            : content && options.targetParticipantIds?.includes(characterParticipant.id)
              ? `${options.targetParticipantIds.length > 1 ? WHISPER_MARK_SHARED : WHISPER_MARK} ${content}`
              : content),
      activeUserParticipantId: speakingAsParticipantId,
      isContinueMode,
      contextCompressionSettings: compressionEnabled ? contextCompressionSettings : null,
      cheapLLMSelection,
      bypassCompression,
      // Autonomous-room per-turn context cap (tokens). Clamps the model-derived
      // budget so a token-budgeted room paces its run across multiple turns.
      autonomousContextCap: options.autonomousContextCap,
      reservedOutgoingTokens: extras.reservedTokens,
      // A storyteller turn's plan section carries its own pass instruction.
      turnSkip: storytellerTurn ? undefined : turnSkip,
      offerYield,
      // A bid builds dry and delivers no recall; the bid or plan section
      // trails everything else.
      purpose: isBid ? 'bid' : isOpening ? 'opening' : 'turn',
      storytellerSection,
      cachedCompressionResult: cachedCompressionResponse?.result,
      cachedCompressionMessageCount: cachedCompressionResponse?.cachedMessageCount,
      preRecall,
      // Memory recap: uncensored fallback for Unmoderated chats. The policy
      // routes direct only when the Concierge is on duty and the chat is
      // Unmoderated, so off-duty and exempt chats never engage it.
      uncensoredFallbackOptions: (conciergePolicy?.routeDirect && cheapLLMSelection)
        ? { conciergePolicy, availableProfiles: allProfiles, isDangerousChat: true }
        : undefined,
      onStatusChange: status,
    },
    existingMessages,
    fileProcessing.attachmentsToSend
  )
  let { builtContext, formattedMessages, seatConversation } = await messageContextFor(slate, turnExtras)
  stopKeepAlive()

  // Prevents "Calculating context budget..." from lingering through pre-send setup.
  status('preparing', `Preparing request for ${shownName}...`)

  // The Courier (manual / clipboard transport) short-circuits before the tool
  // and streaming machinery: it renders the request, parks a placeholder,
  // pauses the chat, and the paste resolver resumes it.
  if (isEffectiveCourier) {
    if (isBid) {
      // The Courier is a person with a clipboard; there is nobody to ask for a bid.
      return {
        isMultiCharacter,
        hasContent: false,
        messageId: null,
        userParticipantId,
        isPaused: chat.isPaused,
        bid: { ok: false, reason: 'This character answers through the Courier, which cannot bid.' },
      }
    }
    return dispatchCourierTransport({
      repos,
      chatId,
      chat,
      character,
      characterParticipant,
      userParticipantId,
      isMultiCharacter,
      participantCharacters,
      resolvedIdentity,
      formattedMessages,
      delivery: {
        informContent: builtContext.informContent,
        informRowIds: builtContext.informRowIds,
        mailAlertsOwed: builtContext.mailAlertsOwed,
      },
      streaming: streamingState,
      controller,
      encoder,
    })
  }

  const toolContextFor = (forSlate: TurnToolSlate, forContext: TurnBuiltContext) => buildTurnToolContext({
    chat,
    userId,
    character,
    characterParticipant,
    imageProfileId,
    browserUserAgent: options.browserUserAgent,
    builtContext: forContext,
    slate: forSlate,
    emitCarinaAnswer: (msg, endedWithoutReason) => safeEnqueue(controller, encodeCarinaAnswerEvent(encoder, msg, endedWithoutReason)),
    emitPascalResult: (msg) => safeEnqueue(controller, encodePascalResultEvent(encoder, msg)),
  })
  let toolContext = toolContextFor(slate, builtContext)

  spliceTurnExtras(formattedMessages, turnExtras)
  if (turnExtras.toolChangeNotice) {
    const toolNames = extractToolNames(slate.actualTools)
    logger.info('Injected tool change notification', { chatId, toolCount: toolNames.length, tools: toolNames })
  }
  if (turnExtras.agentModeInstructions) {
    logger.info('Injected agent mode instructions', {
      chatId,
      maxTurns: agentMode.maxTurns,
      enabledSource: agentMode.enabledSource,
      flavor: agentMode.flavor,
    })
  }

  // The request is whole: does it fit the model's window? A request past the
  // hard limit is never sent. It is rebuilt once with no tools (dry, as the
  // text-tool retry below is), and refused when that is still too large.
  status('validating', `Validating context for ${shownName}...`)
  const fitFor = (forSlate: TurnToolSlate, extras: ReturnType<typeof collectTurnExtras>) => {
    const fit = measureTurnFit({
      messages: formattedMessages,
      toolSchemaTokens: extras.toolSchemaTokens,
      budget: builtContext.budget,
      windowKnown: isContextWindowKnown(streamingState.effectiveProfile.provider, streamingState.effectiveProfile.modelName, streamingState.effectiveProfile),
    })
    logTurnFit(fit, {
      chatId,
      characterName: character.name,
      streaming: streamingState,
      toolCount: forSlate.actualTools.length,
      reservedOutgoingTokens: extras.reservedTokens,
      compressionApplied: builtContext.compressionApplied ?? false,
    })
    return fit
  }
  const refuseOversized = (fit: TurnFit): never => {
    throw new ContextWindowExceededError(
      describeWindowOverflow(fit, {
        modelName: streamingState.effectiveProfile.modelName,
        profileName: streamingState.effectiveProfile.name,
      }),
      fit,
    )
  }
  // The gate itself is `settleTurnFit`; what it is given here is how this
  // turn is measured and how it is rebuilt with no tools.
  const rebuildWithoutTools = async (fit: TurnFit) => {
    logger.warn('Request does not fit the model window with tools; rebuilding the turn with none', {
      chatId,
      characterId: character.id,
      model: streamingState.effectiveProfile.modelName,
      estimatedInputTokens: fit.estimatedInputTokens,
      toolSchemaTokens: fit.toolSchemaTokens,
      hardInputLimit: fit.hardInputLimit,
    })
    status('warning', `No room for tools in ${streamingState.effectiveProfile.modelName}'s context window; ${shownName} answers without them this turn.`)
    slateParams.noRoomForTools = true
    slate = await resolveTurnToolSlate(slateParams)
    turnExtras = turnExtrasFor(slate)
    const firstTranscript = builtContext.transcript
    ;({ builtContext, formattedMessages, seatConversation } = await runDry(`no-tools-rebuild:${chatId}`, () =>
      messageContextFor(slate, turnExtras, { repos: dryRepositories(repos), transcript: firstTranscript })))
    toolContext = toolContextFor(slate, builtContext)
    spliceTurnExtras(formattedMessages, turnExtras)
  }
  // A bid over the limit is declined, never rebuilt: one call, nothing saved.
  let { fit: turnFit } = await settleTurnFit({
    measure: () => fitFor(slate, turnExtras),
    hasTools: () => slate.actualTools.length > 0,
    rebuildWithoutTools,
    ...(isBid ? { mayRebuild: false } : { refuse: refuseOversized }),
  })
  if (turnFit.verdict === 'over') {
    return {
      isMultiCharacter,
      hasContent: false,
      messageId: null,
      userParticipantId,
      isPaused: chat.isPaused,
      bid: { ok: false, reason: `The request does not fit ${streamingState.effectiveProfile.modelName}'s context window.` },
    }
  }
  // A slate cut for room (or dropped whole, above) is told to the room, where
  // it stays: once when it starts, and again only when it changes (#777). The
  // Tools dialog reads the record to mark each tool this turn had no room for.
  if (!isBid) {
    recordToolRoom(chatId, {
      characterId: character.id,
      characterName: character.name,
      modelName: streamingState.effectiveProfile.modelName,
      withheld: slate.withheldForBudget,
    })
    // Every character in the room reads it: the name the seat goes by now.
    await postProsperoToolRoomNotice(chatId, {
      characterName: shownName,
      modelName: streamingState.effectiveProfile.modelName,
      kept: extractToolNames(slate.tools),
      withheld: slate.withheldForBudget,
    }, existingMessages)
  }
  if (turnFit.verdict === 'tight') {
    status(
      'warning',
      `Context (~${Math.round(turnFit.estimatedInputTokens / 1000)}k tokens) is close to ${streamingState.effectiveProfile.modelName}'s limit; the reply may be cut short.`
    )
  }

  // A storyteller bid: one call, nothing saved or streamed.
  if (isBid && bidOffer) {
    const bid = await callForBid({
      messages: formattedMessages,
      connectionProfile: streamingState.effectiveProfile,
      apiKey: streamingState.effectiveApiKey,
      modelParams,
      tools: slate.actualTools,
      useNativeWebSearch: false,
      userId,
      chatId,
      characterId: character.id,
    }, bidOffer)
    return {
      isMultiCharacter,
      hasContent: false,
      messageId: null,
      userParticipantId,
      isPaused: chat.isPaused,
      bid,
    }
  }

  if (fileProcessing.fallbackResults.length > 0) {
    safeEnqueue(controller, encodeFallbackInfo(encoder, fileProcessing.fallbackResults))
  }

  // ==========================================================================
  // 6. Generate — the stream, the tool loops, empty-response recovery
  // ==========================================================================
  // Minted before the call so log rows can reference the reply.
  const preGeneratedAssistantMessageId = crypto.randomUUID()

  // Idempotent partial-response preserver shared across every streamMessage
  // call this turn: the first call that finds streamed content writes it with
  // an OOC marker, later calls no-op so the original error still propagates.
  // The turn's tool results, live: the partial preserver reads them so a tool
  // that ran before a stall keeps its TOOL row.
  const toolMessages: ToolMessage[] = []
  const generatedImagePaths: GeneratedImage[] = []

  const preservePartialOnError = makePreservePartialOnError({
    repos,
    chatId,
    character,
    characterParticipant,
    streaming: streamingState,
    preGeneratedAssistantMessageId,
    // A preserved partial is a persisted turn, so it spends this turn's
    // informs exactly as a completed one does.
    informRowIds: builtContext.informRowIds,
    mailAlertsOwed: builtContext.mailAlertsOwed,
    seatNames: builtContext.seatNames,
    getToolArtifacts: () => ({ toolMessages, generatedImagePaths }),
    resolvedToolMode: () => slate.resolvedToolMode,
    toolWhisperContext: () => toolWhisperContextFor(chat, characterParticipant.id, userParticipantId),
  })

  const runPrimary = () => runPrimaryStream({
    repos,
    chatId,
    userId,
    chat,
    character,
    characterParticipant,
    userParticipantId,
    isMultiCharacter,
    formattedMessages,
    modelParams,
    actualTools: slate.actualTools,
    useNativeWebSearch: slate.useNativeWebSearch,
    stop: slate.stopSequences,
    resolvedToolMode: slate.resolvedToolMode,
    formatToolsFor: slate.formatToolsFor,
    seatNames: builtContext.seatNames,
    preGeneratedAssistantMessageId,
    attachedFiles: fileProcessing.attachedFiles,
    originalMessage: options.content,
    // Dangerous-routed context: the Concierge either flagged this content or
    // swapped the profile out for an uncensored one. Either way an auto-picked
    // stand-in must be cleared for it, or the fallback would hand the content
    // straight back to the moderation that refused it.
    isDangerousRouted:
      contentTreatedAsDangerous || streamingState.effectiveProfile.id !== connectionProfile.id,
    conciergePolicy,
    keyFailure,
    streaming: streamingState,
    controller,
    encoder,
    preservePartialOnError,
  })
  let primaryStreamResult = await runPrimary()

  // The provider refused native tools (the refusal is now remembered for an
  // hour). Retry once with text tools: the slate as for a model without native
  // tool calling, and the prompt rebuilt through `buildMessageContext` so the
  // text-tool instructions are in the system prompt. The rebuild is dry — the
  // first build already posted this turn's whispers and spent nothing a second
  // build should spend again — and reads the chat as the first build did.
  if (primaryStreamResult.retryWithTextTools) {
    slate = await resolveTurnToolSlate({ ...slateParams, nativeToolsUnavailable: true })
    turnExtras = turnExtrasFor(slate)
    const firstTranscript = builtContext.transcript
    ;({ builtContext, formattedMessages, seatConversation } = await runDry(`text-tool-retry:${chatId}`, () =>
      messageContextFor(slate, turnExtras, { repos: dryRepositories(repos), transcript: firstTranscript })))
    toolContext = toolContextFor(slate, builtContext)
    spliceTurnExtras(formattedMessages, turnExtras)
    // The text-tool instructions now ride in the prompt: measure again. This
    // rebuild is the only one the retry gets, so an oversized one is refused.
    ;({ fit: turnFit } = await settleTurnFit({
      measure: () => fitFor(slate, turnExtras),
      hasTools: () => slate.actualTools.length > 0,
      rebuildWithoutTools,
      refuse: refuseOversized,
      mayRebuild: false,
    }))
    logger.info('Retrying the turn with text tools after a native-tool refusal', {
      chatId,
      characterId: character.id,
      provider: streamingState.effectiveProfile.provider,
      model: streamingState.effectiveProfile.modelName,
      resolvedToolMode: slate.resolvedToolMode,
      textToolInstructions: !!slate.toolInstructions,
    })
    primaryStreamResult = await runPrimary()
  }
  if (primaryStreamResult.earlyReturn) {
    return primaryStreamResult.earlyReturn
  }

  // Native function-calling loop (agent-mode submit_final_response, the
  // ghost-wrap guardrail and the max-turns force-final pass live there too),
  // then the text-format passes. Both read `streamingState.effectiveCall`
  // first, so after a failover swap they continue on the stand-in's shape.
  const toolLoopShared = {
    chatId,
    userId,
    character,
    preGeneratedAssistantMessageId,
    formattedMessages,
    modelParams,
    toolContext,
    streaming: streamingState,
    toolMessages,
    generatedImagePaths,
    controller,
    encoder,
    preservePartialOnError,
  }
  const runToolLoops = async (): Promise<void> => {
    await runNativeToolLoop({
      ...toolLoopShared,
      repos,
      characterParticipant,
      agentMode,
      actualTools: slate.actualTools,
      useNativeWebSearch: slate.useNativeWebSearch,
    })
    await runTurnTextToolPasses({
      ...toolLoopShared,
      resolvedToolMode: slate.resolvedToolMode,
      useTextBlockTools: slate.useTextBlockTools,
      actualTools: slate.actualTools,
      useNativeWebSearch: slate.useNativeWebSearch,
    })
  }
  await runToolLoops()

  const recovery = await attemptEmptyResponseRecovery({
    state: streamingState,
    toolMessagesLength: toolMessages.length,
    contentWasFlaggedDangerous: contentTreatedAsDangerous,
    conciergePolicy,
    conciergeState: getConciergeState(chat),
    connectionProfile,
    formattedMessages,
    modelParams,
    actualTools: slate.actualTools,
    useNativeWebSearch: slate.useNativeWebSearch,
    resolvedToolMode: slate.resolvedToolMode,
    formatToolsFor: slate.formatToolsFor,
    seatNames: builtContext.seatNames,
    userId,
    chatId,
    character,
    controller,
    encoder,
    preGeneratedAssistantMessageId,
    repos,
    stop: slate.stopSequences,
    fallbackContext: {
      dangerous: contentTreatedAsDangerous,
      // Read from the array, not from what the user uploaded: an image the
      // primary could not take was already replaced by its description
      // upstream, and a chain that still called the turn vision-bearing
      // would skip understudies that are perfectly able to answer it.
      needsVision: collectAttachmentMimeTypes(formattedMessages).some((m) => m.startsWith('image/')),
      needsTools: slate.actualTools.length > 0,
    },
  })

  // The recovery's answer arrived after the tool loops ran. An answer that is
  // only a tool call (or carries text-protocol markers) has not been acted on
  // yet, so the loops run again — on the stand-in's own shape (#182). With no
  // calls in the response both loops return at once.
  if (recovery.recovered) {
    logger.debug('Running the tool loops on the recovered response', {
      chatId,
      profileId: streamingState.effectiveProfile.id,
      routeVia: streamingState.routeVia,
    })
    await runToolLoops()
  }

  // ==========================================================================
  // 7. Settle — reply, pass, yield, stop or empty
  // ==========================================================================
  return settleTurn({
    repos,
    chatId,
    userId,
    chat,
    character,
    characterParticipant,
    seatNames: builtContext.seatNames,
    isMultiCharacter,
    userParticipantId,
    operatorName: resolvedIdentity.name,
    offerYield,
    turnSkip,
    streaming: streamingState,
    toolMessages,
    generatedImagePaths,
    toolContext,
    mailAlertsOwed: builtContext.mailAlertsOwed,
    recovery,
    contentWasFlaggedDangerous: contentTreatedAsDangerous,
    conciergePolicy,
    controller,
    encoder,
    finalizeReply: () => finalizeMessageResponse({
      repos,
      chatId,
      userId,
      chat,
      character,
      characterParticipant,
      userParticipantId,
      isMultiCharacter,
      isContinueMode,
      generatedImagePaths,
      toolMessages,
      preGeneratedAssistantMessageId,
      connectionProfile,
      controller,
      encoder,
      streaming: streamingState,
      compression: {
        seatConversation,
        content,
        builtContext,
        compressionEnabled,
        cheapLLMSelection,
        contextCompressionSettings,
        allProfiles,
      },
      storyteller: storytellerTurn,
      effectCeiling: slate.effectCeiling,
      triggers: {
        conciergePolicy,
        chatSettings,
        participantCharacters,
        resolvedIdentity,
        userCharacterId: resolvedIdentity.characterId || undefined,
      },
    }),
  })
}

/**
 * Storyteller: the bid section, or a speaking turn's plan. Both ride as the
 * last trailing section, never in the system prefix, so a bid shares the
 * character's cached prefix with the turn it may become.
 */
function buildStorytellerSection(params: {
  chatId: string
  isBid: boolean
  storytellerTurn: StorytellerTurnContext | undefined
  slate: TurnToolSlate
  character: { name: string; talkativeness?: number | null }
  characterParticipant: { id: string; status?: string; talkativeness?: number | null }
}): { bidOffer: StorytellerBidOffer | null; storytellerSection: string | undefined } {
  const { isBid, storytellerTurn, slate, character, characterParticipant } = params
  if (isBid) {
    const bidOffer = buildBidOffer({
      tools: slate.tools,
      customToolEffects: slate.customToolEffects,
      pluginToolEffects: slate.pluginToolEffects,
      silent: characterParticipant.status === 'silent',
    })
    return {
      bidOffer,
      storytellerSection: buildBidSection({
        characterName: character.name,
        talkativeness: characterParticipant.talkativeness ?? character.talkativeness ?? 0.5,
        offer: bidOffer,
      }),
    }
  }
  if (!storytellerTurn) return { bidOffer: null, storytellerSection: undefined }

  logger.debug('[Storyteller] Speaking turn carries its bid', {
    chatId: params.chatId,
    participantId: characterParticipant.id,
    roundId: storytellerTurn.bidRecord.roundId,
    tier: storytellerTurn.bidRecord.tier,
    ceiling: slate.effectCeiling,
  })
  return {
    bidOffer: null,
    storytellerSection: buildPlanSection({
      plan: storytellerTurn.bidRecord.plan,
      tier: storytellerTurn.bidRecord.tier,
      toolsNamed: storytellerTurn.bidRecord.toolsNamed,
      spokenSince: storytellerTurn.spokenSince,
      allowedTools: extractToolNames(slate.tools),
    }),
  }
}

/**
 * Log a turn's fit (`measureTurnFit`): debug when it fits, a warning with the
 * whole breakdown when it is tight or over.
 */
function logTurnFit(fit: TurnFit, context: {
  chatId: string
  characterName: string
  streaming: StreamingState
  toolCount: number
  reservedOutgoingTokens: number
  compressionApplied: boolean
}): void {
  const details = {
    chatId: context.chatId,
    characterName: context.characterName,
    provider: context.streaming.effectiveProfile.provider,
    model: context.streaming.effectiveProfile.modelName,
    verdict: fit.verdict,
    estimatedInputTokens: fit.estimatedInputTokens,
    messageTokens: fit.messageTokens,
    toolSchemaTokens: fit.toolSchemaTokens,
    toolCount: context.toolCount,
    safeInputLimit: fit.safeInputLimit,
    hardInputLimit: fit.hardInputLimit,
    modelContextLimit: fit.totalLimit,
    reservedOutgoingTokens: context.reservedOutgoingTokens,
    compressionApplied: context.compressionApplied,
  }
  if (fit.verdict === 'fits') {
    logger.debug('Request fits the model safe input limit', details)
    return
  }
  logger.warn(
    fit.verdict === 'over'
      ? 'Request exceeds the model context window and will not be sent as built'
      : 'Request exceeds the model safe input limit; sending with less room for the reply',
    { ...details, overage: fit.estimatedInputTokens - fit.safeInputLimit },
  )
}
