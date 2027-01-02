/**
 * Primary Stream Service
 *
 * Wraps the orchestrator's initial `streamMessage` call — the very first
 * LLM turn after the slate has been assembled — plus the two recovery
 * branches that fork off of its error path:
 *
 *   1. **Native tools refused.** If the upstream rejects function calling
 *      (Ollama's "does not support tools", some Gemini 3 variants) on a
 *      native turn, record the refusal for the route
 *      (`recordNativeToolRefusal`, one hour) and return
 *      `retryWithTextTools`: the orchestrator rebuilds the turn with text
 *      tools and calls this once more.
 *   2. **Request-limit recovery.** If the upstream signals a recoverable
 *      request error (token-limit overrun, PDF page cap, etc.), delegate
 *      to `attemptRequestLimitRecovery`. On success that returns a fully-
 *      finalized message, so the orchestrator must short-circuit; this
 *      service surfaces that via the `earlyReturn` field on its result.
 *      A recovery the operator stopped before its first word filed nothing:
 *      the result is empty, and the turn closes as a stopped one.
 *
 * Neither starts once prose has been shown: the text is kept, with the reason.
 *
 * The pre-stream "Sending to..." status, the streaming/responding status
 * gate that flips on the first content chunk live here. Mutations: `streaming.fullResponse`,
 * `streaming.usage`, `streaming.cacheUsage`, `streaming.attachmentResults`,
 * `streaming.rawResponse`, `streaming.thoughtSignature`, `streaming.reasoningContent`, and
 * `streaming.hasStartedStreaming` are written in place.
 *
 * `makePreservePartialOnError` builds the idempotent partial-preserver that
 * every streamMessage callsite in the orchestrator (and its extracted
 * siblings) shares. The closure preserves the prose of `streaming.fullResponse`
 * (its tool-call markers taken out, an OOC marker explaining the abrupt end
 * added) to the DB exactly once across the whole turn — subsequent callers
 * no-op. With no prose left, the rows of the tools that ran are kept alone.
 */

import type { SeatNameTerms } from '@/lib/characters/outward/seat-names'
import { markMailAlertsDelivered, type MailAlertsOwed } from '@/lib/post-office/mailbox'
import { createServiceLogger } from '@/lib/logging/create-logger'
import {
  encodeContentChunk,
  encodeStatusEvent,
  safeEnqueue,
  streamMessage,
  applyReasoningChunk,
  flushReasoningSegment,
  type StreamOptions,
} from './streaming.service'
import { saveAssistantMessage } from './message-finalizer.service'
import { stripBrokenReplyMarkers } from './text-tool-strategies'
import { saveToolMessages, type ToolWhisperContext } from './tool-execution.service'
import { buildRouteTrail } from './route-trail'
import { readPauseNow } from './pause-now'
import { addCallUsage } from './turn-usage'
import { attemptRequestLimitRecovery } from './recovery.service'
import { attemptHardErrorFailover } from './provider-failover.service'
import { collectAttachmentMimeTypes } from '@/lib/chat/image-transport-budget'
import { getConciergeState } from '@/lib/concierge/chat-override'
import { summarizeFallbackAttempts } from '@/lib/llm/fallback'
import { NoUsableKeyError, isRecoverableRequestError, isToolUnsupportedError } from '@/lib/llm/errors'
import { recordNativeToolRefusal } from '@/lib/llm/model-catalog'
import { stripCharacterNamePrefix, normalizeContentBlockFormat } from '@/lib/llm/message-formatter'

import type { getRepositories } from '@/lib/repositories/factory'
import type { Character, ChatMetadataBase } from '@/lib/schemas/types'
import type {
  AttachedFile,
  FormatToolsFor,
  GeneratedImage,
  ProcessMessageResult,
  StreamingState,
  ToolMessage,
  TurnToolMode,
} from './types'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('PrimaryStream')

export interface MakePreservePartialOnErrorOptions {
  /** The seat's own name terms (`BuiltContext.seatNames`), for stripping a leading `[Name]`. */
  seatNames?: SeatNameTerms | null
  repos: ReturnType<typeof getRepositories>
  chatId: string
  character: Character
  characterParticipant: { id: string }
  streaming: StreamingState
  preGeneratedAssistantMessageId: string
  /** The turn's tool mode as it is when the stream breaks off: a turn that is rebuilt can change it. */
  resolvedToolMode: () => TurnToolMode
  /** Who may read the results of the tools that ran (`toolWhisperContextFor`). */
  toolWhisperContext: () => Promise<ToolWhisperContext>
  /**
   * This turn's inform rows (`BuiltContext.informRowIds`). A preserved partial
   * IS a persisted assistant message, and the passage was delivered — the
   * model read it before the stream fell over — so these are consumed here
   * too. Empty on a swipe and on turns with no informs.
   */
  informRowIds?: string[]
  /**
   * This turn's announced letters (`BuiltContext.mailAlertsOwed`). Marked
   * alerted here for the same reason as the informs: the model read them and
   * the turn is now a persisted message.
   */
  mailAlertsOwed?: MailAlertsOwed | null
  /**
   * The turn's live tool results, read when a partial is preserved. A tool
   * that ran before the stream fell over took effect; its TOOL row is saved
   * beside the partial rather than lost. Absent saves none.
   */
  getToolArtifacts?: () => { toolMessages: ToolMessage[]; generatedImagePaths: GeneratedImage[] }
}

/**
 * Keeps what a broken-off turn had. `brokenFrom` is where the response that
 * broke off begins in `streaming.fullResponse`; what is before it came from
 * responses that had finished.
 */
export type PreservePartialOnError = (error: unknown, brokenFrom?: number) => Promise<void>

/**
 * Build the per-turn partial-response preserver. The returned closure is
 * idempotent across all callsites for the lifetime of the turn — the first
 * call that finds streamed content, or tools that ran, writes it to the DB;
 * subsequent calls early-return so the original error still propagates.
 */
export function makePreservePartialOnError(opts: MakePreservePartialOnErrorOptions): PreservePartialOnError {
  const {
    repos, chatId, character, characterParticipant, streaming, preGeneratedAssistantMessageId,
    informRowIds, mailAlertsOwed, getToolArtifacts,
  } = opts
  let partialPreserved = false

  /**
   * No prose is left, so there is no reply to save; the tools that ran took
   * effect, and their rows are kept as a tools-only turn's are. The informs stay
   * pending, as on such a turn, because no line was spoken.
   */
  async function keepToolRowsAlone(
    toolMessages: ToolMessage[],
    generatedImagePaths: GeneratedImage[],
    errorReason: string,
  ): Promise<void> {
    const ids = { chatId, characterId: character.id, toolMessageCount: toolMessages.length, error: errorReason }
    if (toolMessages.length === 0) {
      logger.debug('Nothing to keep of a reply that broke off inside a tool call', ids)
      return
    }
    try {
      await saveToolMessages(
        repos, chatId, toolMessages, generatedImagePaths, character.id, characterParticipant.id, await opts.toolWhisperContext(),
      )
      await markMailAlertsDelivered(mailAlertsOwed, { chatId, via: 'preserved-partial' })
      logger.info('Kept the tool results of a reply that broke off with no prose', ids)
    } catch (persistError) {
      logger.error('Failed to persist the tool results of a reply that broke off', {
        ...ids,
        persistError: getErrorMessage(persistError),
      })
    }
  }

  return async function preservePartialOnError(error: unknown, brokenFrom = 0): Promise<void> {
    if (partialPreserved) return
    const { toolMessages, generatedImagePaths } = getToolArtifacts?.() ?? { toolMessages: [], generatedImagePaths: [] }
    // Gated on what there is to keep. `hasStartedStreaming` is set by the
    // primary stream only, so a native tool loop continuation after a silent
    // tool call — the prose the user has already seen — used to be dropped on a
    // stall.
    if (streaming.fullResponse.length === 0 && toolMessages.length === 0) {
      return
    }
    partialPreserved = true
    const errorReason = getErrorMessage(error)
    const prose = stripBrokenReplyMarkers(streaming.fullResponse, {
      resolvedToolMode: opts.resolvedToolMode(),
      profile: streaming.effectiveProfile,
      brokenFrom,
    })
    if (!prose.trim()) {
      await keepToolRowsAlone(toolMessages, generatedImagePaths, errorReason)
      return
    }
    const normalizedPartial = normalizeContentBlockFormat(prose)
    const cleanedPartial = opts.seatNames
      ? stripCharacterNamePrefix(normalizedPartial, opts.seatNames.ownTerms[0], opts.seatNames.ownTerms.slice(1))
      : stripCharacterNamePrefix(normalizedPartial, character.name, character.aliases)
    const preservedContent = `${cleanedPartial.trimEnd()}\n\n{{OOC: stream ended abruptly (${errorReason})}}`

    try {
      const preservedMessageId = await saveAssistantMessage(
        repos,
        chatId,
        character,
        characterParticipant,
        preservedContent,
        streaming.usage,
        streaming.rawResponse,
        streaming.thoughtSignature,
        generatedImagePaths,
        toolMessages,
        preGeneratedAssistantMessageId,
        streaming.effectiveProfile.provider,
        streaming.effectiveProfile.modelName,
        await opts.toolWhisperContext(),
        streaming.reasoningContent,
        streaming.reasoningSegments,
        undefined,
        // A preserved partial is still this turn's record: whoever fell over
        // before it belongs on the call sheet. Null when nothing did.
        buildRouteTrail(streaming, { chatId, messageId: preGeneratedAssistantMessageId })
      )
      // The content reached the model, and it is now a persisted turn — so the
      // informs it carried are spent. Failing to consume here would deliver the
      // same passage again on the seat's next turn.
      if (informRowIds && informRowIds.length > 0) {
        const consumed = await repos.chatInforms.markConsumed(informRowIds, preservedMessageId)
        logger.debug('Consumed informs on preserved partial response', {
          chatId,
          messageId: preservedMessageId,
          requested: informRowIds.length,
          consumed,
        })
      }
      await markMailAlertsDelivered(mailAlertsOwed, { chatId, via: 'preserved-partial' })
      logger.info('Preserved partial streamed response after upstream error', {
        chatId,
        messageId: preservedMessageId,
        characterId: character.id,
        characterName: character.name,
        provider: streaming.effectiveProfile.provider,
        model: streaming.effectiveProfile.modelName,
        partialLength: streaming.fullResponse.length,
        toolMessageCount: toolMessages.length,
        error: errorReason,
      })
    } catch (persistError) {
      logger.error('Failed to persist partial streamed response', {
        chatId,
        characterId: character.id,
        error: getErrorMessage(persistError),
        originalError: errorReason,
      })
    }
  }
}

export interface RunPrimaryStreamOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: { id: string }
  userParticipantId: string | null
  isMultiCharacter: boolean
  formattedMessages: StreamOptions['messages']
  modelParams: Record<string, unknown>
  actualTools: unknown[]
  useNativeWebSearch: boolean
  /** Optional provider stop sequences (e.g. simple-json's `</tool_call>`). */
  stop?: string[]
  /** The turn's resolved tool mode; a stand-in in another mode is passed over. */
  resolvedToolMode: TurnToolMode
  /** `TurnToolSlate.formatToolsFor`: a stand-in's tools in its own shape (#181). */
  formatToolsFor: FormatToolsFor
  /** The seat's own name terms (`BuiltContext.seatNames`): a stand-in's `[Name]` prefill. */
  seatNames?: SeatNameTerms | null
  preGeneratedAssistantMessageId: string
  attachedFiles: AttachedFile[]
  originalMessage?: string
  /**
   * Whether this turn is running in dangerous-routed territory. Threaded into
   * the fallback chain so an auto-picked stand-in stays `isDangerousCompatible`
   * — a reroute that quietly drafts a mainstream model hands the content back
   * to the moderation that refused it.
   */
  isDangerousRouted?: boolean
  /**
   * The chat's Concierge policy. A thrown content refusal is retried on the
   * uncensored understudy, when the policy allows failover, before the
   * fallback chain runs.
   */
  conciergePolicy?: ResolvedConciergePolicy
  /**
   * Why the effective profile has no key to send (`resolveTurnApiKey`). The
   * profile is then not called, and its stand-ins are asked as after a call
   * that failed.
   */
  keyFailure?: string | null
  /** Mutated in place. */
  streaming: StreamingState
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  preservePartialOnError: PreservePartialOnError
}

export interface PrimaryStreamResult {
  /** Set when `attemptRequestLimitRecovery` handled the whole request and
   * the orchestrator should short-circuit instead of continuing into the
   * native tool loop. */
  earlyReturn?: ProcessMessageResult
  /**
   * The provider refused this turn's native tools. The refusal is recorded;
   * the orchestrator re-resolves the slate with `nativeToolsUnavailable`,
   * rebuilds the prompt and calls `runPrimaryStream` once more.
   */
  retryWithTextTools?: true
}

/**
 * Run the orchestrator's primary (post-context-build) stream, including the
 * native-tools-refused hand-back and the request-limit recovery branches.
 */
export async function runPrimaryStream(opts: RunPrimaryStreamOptions): Promise<PrimaryStreamResult> {
  const {
    chatId, userId, chat, character, characterParticipant, userParticipantId, isMultiCharacter,
    formattedMessages, modelParams, actualTools, useNativeWebSearch,
    stop, resolvedToolMode, formatToolsFor, preGeneratedAssistantMessageId,
    attachedFiles, originalMessage, isDangerousRouted, conciergePolicy, keyFailure,
    streaming, controller, encoder, preservePartialOnError,
    repos,
  } = opts

  safeEnqueue(controller, encodeStatusEvent(encoder, {
    stage: 'sending',
    message: `Sending to ${character.name}...`,
    characterName: character.name,
    characterId: character.id,
  }))

  try {
    if (keyFailure) throw new NoUsableKeyError(keyFailure)
    for await (const chunk of streamMessage({
      messages: formattedMessages,
      connectionProfile: streaming.effectiveProfile,
      apiKey: streaming.effectiveApiKey,
      modelParams,
      tools: actualTools,
      useNativeWebSearch,
      userId,
      messageId: preGeneratedAssistantMessageId,
      chatId,
      characterId: character.id,
      stop,
    })) {
      // Capture + live-forward reasoning ("thinking") on any chunk. DISPLAY ONLY.
      applyReasoningChunk(streaming, chunk, controller, encoder)
      if (chunk.content) {
        if (!streaming.hasStartedStreaming) {
          safeEnqueue(controller, encodeStatusEvent(encoder, {
            stage: 'streaming',
            message: `${character.name} is responding...`,
            characterName: character.name,
            characterId: character.id,
          }))
          streaming.hasStartedStreaming = true
        }
        // Prose resumed — close any pending reasoning run into a positioned segment.
        flushReasoningSegment(streaming)
        streaming.fullResponse += chunk.content
        safeEnqueue(controller, encodeContentChunk(encoder, chunk.content))
      }

      if (chunk.done) {
        addCallUsage(streaming, chunk)
        streaming.attachmentResults = chunk.attachmentResults || null
        streaming.rawResponse = chunk.rawResponse
        // This response's own thinking blocks, beside the raw response they
        // came with (#548); none is none, never an earlier response's.
        streaming.thinkingBlocks = chunk.thinkingBlocks
        if (chunk.thoughtSignature) {
          streaming.thoughtSignature = chunk.thoughtSignature
        }
        // Flush any trailing reasoning that arrived without subsequent prose.
        flushReasoningSegment(streaming)
      }
    }
  } catch (streamingError) {
    // What replaces a reply (the text-tool retry, the request-limit recovery)
    // writes its own words and not these, so it runs only while no prose has
    // been shown. Otherwise the text is kept below, with the reason after it.
    const proseShown = streaming.fullResponse.trim().length > 0

    // The provider refused native tools (Ollama's "does not support tools",
    // some Gemini 3 variants). Remember it for the route, so its next turn
    // sends text tools first, and hand the turn back to the orchestrator to
    // rebuild with text tools: their instructions belong in the system prompt,
    // which only `buildMessageContext` writes. Never re-sent with no tools.
    if (isToolUnsupportedError(streamingError) && resolvedToolMode === 'native' && actualTools.length > 0) {
      logger.warn('Provider refused native tools; text tools are used from here on', {
        chatId,
        retryingTurn: !proseShown,
        provider: streaming.effectiveProfile.provider,
        model: streaming.effectiveProfile.modelName,
        toolCount: actualTools.length,
        error: getErrorMessage(streamingError),
      })
      recordNativeToolRefusal({
        provider: streaming.effectiveProfile.provider,
        modelName: streaming.effectiveProfile.modelName,
        baseUrl: streaming.effectiveProfile.baseUrl,
      })
      if (!proseShown) {
        safeEnqueue(controller, encodeStatusEvent(encoder, {
          stage: 'sending',
          message: `Retrying with text tools for ${character.name}...`,
          characterName: character.name,
          characterId: character.id,
        }))
        return { retryWithTextTools: true }
      }
    }
    // Request-limit recovery: token-limit / PDF-page-cap / etc. attemptRequestLimitRecovery
    // produces a fully-finalized assistant message on success, so the
    // orchestrator must short-circuit via earlyReturn.
    const recoverable = isRecoverableRequestError(streamingError)
    if (recoverable && proseShown) {
      logger.info('Recoverable request error after text was shown; keeping the text instead', {
        chatId,
        provider: streaming.effectiveProfile.provider,
        model: streaming.effectiveProfile.modelName,
        partialLength: streaming.fullResponse.length,
        error: getErrorMessage(streamingError),
      })
    } else if (recoverable) {
      logger.info('Recoverable request error detected, attempting recovery', {
        chatId,
        provider: streaming.effectiveProfile.provider,
        model: streaming.effectiveProfile.modelName,
        attachmentCount: attachedFiles.length,
        error: getErrorMessage(streamingError),
      })

      // Recovery runs on the profile the turn actually ran on, and that
      // profile's key: `effectiveProfile` and `effectiveApiKey` are one pair.
      const recoveryResult = await attemptRequestLimitRecovery({
        controller,
        encoder,
        character,
        connectionProfile: streaming.effectiveProfile,
        apiKey: streaming.effectiveApiKey,
        attachedFiles,
        originalMessage,
        error: streamingError,
        repos,
        chatId,
        userId,
        characterParticipantId: characterParticipant.id,
        staticFallback: chat.chatType !== 'autonomous',
      })

      if (recoveryResult.success) {
        logger.info('Request limit recovery successful', {
          chatId,
          messageId: recoveryResult.messageId,
          isStaticFallback: recoveryResult.isStaticFallback,
        })
        return {
          earlyReturn: {
            isMultiCharacter,
            hasContent: true,
            messageId: recoveryResult.messageId || null,
            userParticipantId,
            isPaused: await readPauseNow(repos, chatId, chat.isPaused),
          },
        }
      }

      // The operator pressed Stop before the recovery's first word. The turn
      // ends as a stop (`settleTurn`), never as the primary's error, and no
      // stand-in is asked. Stopped later, its words were filed: see above.
      if (recoveryResult.stopped) {
        logger.info('Request limit recovery stopped before the first word; closing the turn as stopped', { chatId })
        return {}
      }

      logger.warn('Request limit recovery failed, propagating error', { chatId })
    }

    // Fallback chain. The profile named an understudy, or is willing to have
    // one drafted; give them the turn before the error reaches the user. Not
    // reached for a token-limit overrun or a tool-unsupported rejection —
    // `classifyFallbackTrigger` refuses those, so the two branches above keep
    // their exclusive claim on them.
    const failover = await attemptHardErrorFailover({
      state: streaming,
      error: streamingError,
      conciergePolicy,
      conciergeState: getConciergeState(chat),
      repos,
      context: {
        userId,
        purpose: 'chat',
        dangerous: isDangerousRouted === true,
        // What the array carries, not what the user uploaded — see the same
        // note in the orchestrator's empty-response call.
        needsVision: collectAttachmentMimeTypes(formattedMessages).some((m) => m.startsWith('image/')),
        needsTools: actualTools.length > 0,
        alreadyTried: [],
      },
      formattedMessages,
      seatNames: opts.seatNames,
      modelParams,
      actualTools,
      useNativeWebSearch,
      resolvedToolMode,
      formatToolsFor,
      chatId,
      character,
      controller,
      encoder,
      preGeneratedAssistantMessageId,
      stop,
    })

    if (failover.recovered) {
      return {}
    }

    // The operator pressed Stop while the failover was under way. The walk
    // stopped calling stand-ins; the turn ends as a stop — what streamed is
    // kept by the turn's close — never as the primary's error.
    if (failover.stopped) {
      logger.info('Failover ended by the operator\'s stop; closing the turn as stopped', {
        chatId,
        profileId: streaming.effectiveProfile.id,
        attempts: failover.attempts.length,
        partialLength: streaming.fullResponse.length,
      })
      return {}
    }

    await preservePartialOnError(streamingError)

    // Name the understudies in the error the user sees. Without this the
    // chain is invisible: the message would blame the primary for a failure
    // three providers deep.
    if (failover.attempts.length > 1) {
      const summary = summarizeFallbackAttempts(failover.attempts, failover.tierPickWasOffered)
      const original = streamingError instanceof Error ? streamingError : new Error(String(streamingError))
      original.message = `${original.message} (${summary})`
      throw original
    }

    throw streamingError
  }

  return {}
}
