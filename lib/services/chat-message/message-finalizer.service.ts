/**
 * Message Finalizer Service
 *
 * Handles assistant message persistence, completion events, token tracking,
 * assistant-side RNG auto-detection, and background memory/summary triggers.
 */

import { linkStoreTakesWrites } from '@/lib/files/link-store-guard'
import { markMailAlertsDelivered } from '@/lib/post-office/mailbox'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { cleanReplyAsSeat } from './reply-speaker-cleanup'
import {
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  resolveCycleOrder,
  loadRoomCharacters,
  isUsersTurn,
  isUserDrivenSeat,
  isAllLLMChat,
  loneCharacterHasAnswered,
  turnClosesCycle,
} from '@/lib/chat/turn-manager'
import { endedWithoutFinishReason } from '@/lib/llm/extract-finish-reason'
import { calculateMaxAvailable, CONTEXT_HISTORY_BUDGET_RATIO } from '@/lib/llm/model-context-data'
import { executeRngTool, formatRngResults } from '@/lib/tools/handlers/rng-handler'

import type { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadataBase, Character, ConnectionProfile, MessageEvent } from '@/lib/schemas/types'
import type { GeneratedImage, NextSpeakerInfo, ProcessMessageResult, StreamingState, CompressionContext, TriggerContext, ToolMessage, ReasoningSegment } from './types'
import { saveToolMessages, type ToolWhisperContext } from './tool-execution.service'
import { toolWhisperContextFor } from './tool-whisper-context'
import { encodeDoneEvent, encodeCarinaAnswerEvent, encodePascalResultEvent, encodeStatusEvent, encodeConfirmationResultEvent, safeEnqueue } from './streaming.service'
import { maybeConfirmAnswer } from './answer-confirmation.service'
import {
  triggerTurnMemoryExtraction,
  triggerContextSummaryCheck,
  triggerChatDangerClassification,
  type MemoryChatSettings,
} from './memory-trigger.service'
import { triggerAsyncCompression } from './compression-cache.service'
import { detectAndConvertRngPatterns } from './rng-pattern-detector.service'
import { runCarinaMarkupQuery } from '@/lib/services/carina/markup-runner'
import { runReplyTriggers } from './trigger-phrase-sites'
import { buildRouteTrail } from './route-trail'
import { readPauseNow } from './pause-now'
import { addCallUsage } from './turn-usage'
import type { RouteAttempt } from '@/lib/schemas/chat.types'
import type { StorytellerTurnContext } from '@/lib/storyteller/types'
import type { ToolEffect } from '@/lib/tools/effects'
import { resolveChatSetting } from '@/lib/settings/chat-ladder'
import { getErrorMessage } from '@/lib/error-utils'
import { isUnreadableError } from '@/lib/database/repository-errors'

const logger = createServiceLogger('MessageFinalizer')

export interface FinalizeMessageResponseOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: { id: string; status?: string }
  userParticipantId: string | null
  isMultiCharacter: boolean
  isContinueMode: boolean
  generatedImagePaths: GeneratedImage[]
  toolMessages: ToolMessage[]
  preGeneratedAssistantMessageId?: string
  connectionProfile: ConnectionProfile
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  streaming: StreamingState
  compression: CompressionContext
  triggers: TriggerContext
  /**
   * A storyteller speaking turn: the bid it carries out (stored on the
   * message, re-applied on swipe) and its effect ceiling (trigger phrases
   * above it are skipped). Memory extraction, the summary fold and the danger
   * classification wait for the round's end (`runStorytellerRoundHousekeeping`).
   */
  storyteller?: StorytellerTurnContext
  /**
   * The turn's effect ceiling (a storyteller bid, an autonomous room without
   * destructive permission), so a Carina query this reply's markup starts
   * runs under it. Unset = no ceiling.
   */
  effectCeiling?: ToolEffect
}

/**
 * Finalize a successful assistant text response.
 */
export async function finalizeMessageResponse({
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
  streaming,
  compression,
  triggers,
  storyteller,
  effectCeiling,
}: FinalizeMessageResponseOptions): Promise<ProcessMessageResult> {
  const { fullResponse, effectiveProfile, attachmentResults, rawResponse, thoughtSignature, reasoningContent, reasoningSegments } = streaming
  const { seatConversation, content, builtContext, compressionEnabled, cheapLLMSelection, contextCompressionSettings, allProfiles } = compression
  const { conciergePolicy, chatSettings, participantCharacters, resolvedIdentity, userCharacterId } = triggers
  // A reply the operator hard-stopped is kept as it streamed: nothing here may
  // rewrite it (answer confirmation) or act on its half-finished words (dice,
  // trigger phrases, Carina markup).
  const turnStopped = isCurrentTurnStopped()
  // The seat's own leading name tag stripped, and the reply cut where it began
  // another participant's turn — the one clean-up every filed reply gets.
  const { normalized: normalizedResponse, leadingStripped, cleaned } = cleanReplyAsSeat({
    response: fullResponse,
    seatNames: builtContext.seatNames,
    character,
    isMultiCharacter,
    participantCharacters,
    chatId,
  })
  let cleanedResponse = cleaned

  // Re-base captured tool-call prose anchors from streamed-response coordinates
  // into final stored-content coordinates. The position-shifting transforms are
  // the leading-prefix strip (always a leading-only removal) and, in rare
  // hijack cases, the foreign-speaker tail truncation. `leadingStripDelta`
  // captures ONLY the leading shift; the clamp to `cleanedResponse.length`
  // below absorbs any tail truncation (anchors that fell into the cut-off tail
  // were in hijacked content and collapse harmlessly to the end). If
  // normalizeContentBlockFormat rewrote the body (rare content-block
  // extraction), offsets no longer map — drop them and the tool blocks fall
  // back to bottom-of-bubble rendering.
  const normalizeRewroteBody = normalizedResponse !== fullResponse
  const leadingStripDelta = normalizedResponse.length - leadingStripped.length
  let rebasedAnchorCount = 0
  for (const tm of toolMessages) {
    if (typeof tm.anchorOffset !== 'number') continue
    if (normalizeRewroteBody) {
      tm.anchorOffset = undefined
      continue
    }
    tm.anchorOffset = Math.max(0, Math.min(cleanedResponse.length, tm.anchorOffset - leadingStripDelta))
    rebasedAnchorCount++
  }
  if (rebasedAnchorCount > 0) {
    logger.debug('Re-based tool-call prose anchors into stored-content coordinates', {
      chatId,
      characterName: character.name,
      anchored: rebasedAnchorCount,
      leadingStripDelta,
    })
  }

  // Re-base reasoning ("thinking") segment offsets into stored-content
  // coordinates using the SAME transform as the tool anchors above — both were
  // captured against the streamed `streaming.fullResponse`. If the body was
  // rewritten (content-block extraction), the offsets no longer map: drop them
  // to a single offset-0 block so the thinking still renders (just un-spliced).
  // DISPLAY ONLY — this only affects where the block appears, never the model.
  let rebasedReasoning: ReasoningSegment[] | null = null
  if (reasoningSegments && reasoningSegments.length > 0) {
    if (normalizeRewroteBody) {
      // Collapse to one leading block: positions are invalid, content still good.
      rebasedReasoning = [{
        anchorOffset: 0,
        content: reasoningSegments.map(s => s.content).join(''),
        seq: reasoningSegments[0].seq,
      }]
    } else {
      rebasedReasoning = reasoningSegments.map(s => ({
        ...s,
        anchorOffset: Math.max(0, Math.min(cleanedResponse.length, s.anchorOffset - leadingStripDelta)),
      }))
    }
    logger.debug('Re-based reasoning segments into stored-content coordinates', {
      chatId,
      characterName: character.name,
      segments: rebasedReasoning.length,
      collapsed: normalizeRewroteBody,
      leadingStripDelta,
    })
  }

  // ==========================================================================
  // Answer confirmation (consistency check + re-affirmation)
  // ==========================================================================
  // Between response-cleaning and persistence: vet a character's tool-using
  // reply against what it was told (Commonplace Book whisper) and looked up
  // (in-scope read tools) this turn. Annotates the message (and may replace its
  // text with a re-affirmation rewrite). Never blocks the turn; any failure
  // degrades to `confirmed:null`. See answer-confirmation.service.ts.
  const assistantMessageId = preGeneratedAssistantMessageId || crypto.randomUUID()
  let confirmed: boolean | null | undefined
  let confirmationRevised: boolean | null | undefined
  let confirmationNotes: string | null | undefined
  let confirmationOriginalContent: string | null | undefined

  const confirmation = await maybeConfirmAnswer({
    repos,
    chatId,
    userId,
    chat,
    character,
    characterParticipant,
    reply: cleanedResponse,
    messageId: assistantMessageId,
    toolMessages,
    participantCharacters,
    // The instance rung alone; a stopped turn is vetted only when the chat or project says ON.
    globalEnabled: !turnStopped && resolveChatSetting('answerConfirmation', { instance: chatSettings }).value,
    cheapLLMSelection,
    connectionProfile,
    conciergePolicy,
    allProfiles,
    onConfirming: () => safeEnqueue(controller, encodeStatusEvent(encoder, {
      stage: 'confirming',
      message: 'Confirming…',
      characterName: character.name,
      characterId: character.id,
    })),
    onAffirming: () => safeEnqueue(controller, encodeStatusEvent(encoder, {
      stage: 'affirming',
      message: 'Requesting affirmation of questionable results…',
      characterName: character.name,
      characterId: character.id,
    })),
    onUsage: (usage) => addCallUsage(streaming, { usage }),
  })
  // Read here and not before: the check above adds the calls it made.
  const { usage, cacheUsage } = streaming
  if (confirmation) {
    confirmed = confirmation.confirmed
    if ('revised' in confirmation) {
      confirmationRevised = confirmation.revised
      confirmationNotes = confirmation.notes
      if (confirmation.revised && confirmation.revisedContent) {
        // Keep the original for the logs; show the revised reply. A rewrite
        // invalidates tool-call/reasoning anchors computed against the old
        // prose — mirror normalizeRewroteBody: drop tool anchors and
        // collapse reasoning to a single offset-0 block (display only).
        confirmationOriginalContent = cleanedResponse
        cleanedResponse = confirmation.revisedContent
        for (const tm of toolMessages) {
          tm.anchorOffset = undefined
        }
        if (rebasedReasoning && rebasedReasoning.length > 0) {
          rebasedReasoning = [{
            anchorOffset: 0,
            content: rebasedReasoning.map(s => s.content).join(''),
            seq: rebasedReasoning[0].seq,
          }]
        }
      }
    }
  }

  const whisperContext = await toolWhisperContextFor(chat, characterParticipant.id, userParticipantId)

  // The call sheet for this turn: null unless something stepped aside. Composed
  // here, at the one place that knows the turn is over and who answered.
  const routeTrail = buildRouteTrail(streaming, { chatId, messageId: assistantMessageId })

  // Does this line complete the cycle? Read the persisted cycle fresh, before
  // the save advances (and on a wrap, resets) it. Turns mode stops on this; a
  // storyteller turn never chains, so it needs no answer.
  const closedCycle = storyteller ? false : await readTurnClosesCycle(repos, chatId, characterParticipant.id)

  await saveAssistantMessage(
    repos,
    chatId,
    character,
    characterParticipant,
    cleanedResponse,
    usage,
    rawResponse,
    thoughtSignature,
    generatedImagePaths,
    toolMessages,
    assistantMessageId,
    effectiveProfile.provider,
    effectiveProfile.modelName,
    whisperContext,
    reasoningContent,
    rebasedReasoning,
    { confirmed, confirmationRevised, confirmationNotes, confirmationOriginalContent },
    routeTrail
  )

  // A storyteller turn records the bid it carried out, so a swipe re-runs it
  // under the same plan and ceiling. Never model-facing.
  if (storyteller) {
    try {
      await repos.chats.updateMessage(chatId, assistantMessageId, { storytellerBid: storyteller.bidRecord })
    } catch (error) {
      logger.warn('Failed to record the storyteller bid on its message', {
        chatId,
        messageId: assistantMessageId,
        error: getErrorMessage(error),
      })
    }
  }

  // The turn's recall record (stage trace, delivered pools, the ring line the
  // replay reads back) rides on the message it shaped.
  if (builtContext.recallDebugLog && builtContext.recallDebugLog.length > 0) {
    try {
      await repos.chats.updateMessage(chatId, assistantMessageId, { debugMemoryLogs: builtContext.recallDebugLog })
    } catch (error) {
      logger.warn('Failed to store the recall record on the assistant message', {
        chatId,
        messageId: assistantMessageId,
        error: getErrorMessage(error),
      })
    }
  }

  // Consume this turn's informs. Tied to the *persisted* assistant message,
  // never to context building: a provider failure that saved nothing must
  // leave the rows pending for the seat's next attempt, and a turn-skip
  // ([NOTHING TO ADD]) persists no message at all, so the passage waits until
  // the character actually speaks. `informRowIds` is empty on a swipe — a
  // swipe re-applies but never consumes. See `lib/chat/context/inform-block.ts`.
  if (builtContext.informRowIds.length > 0) {
    const consumed = await repos.chatInforms.markConsumed(builtContext.informRowIds, assistantMessageId)
    logger.debug('Consumed informs for turn', {
      chatId,
      messageId: assistantMessageId,
      participantId: characterParticipant.id,
      requested: builtContext.informRowIds.length,
      consumed,
    })
  }

  // Mark the letters Suparṇā announced this turn, on the same footing as the
  // informs above: only now that the reply is persisted. Null on a swipe.
  await markMailAlertsDelivered(builtContext.mailAlertsOwed, { chatId, via: 'finalizer' })

  // Surface the resolved confirmation state to the live client (badge +, on a
  // revision, the replacement bubble text). The persisted columns carry it too,
  // so a page refresh shows the same state.
  if (confirmed !== undefined) {
    safeEnqueue(controller, encodeConfirmationResultEvent(encoder, {
      messageId: assistantMessageId,
      confirmed,
      revised: confirmationRevised === true,
      notes: confirmationNotes ?? null,
      ...(confirmationRevised === true ? { content: cleanedResponse } : {}),
    }))
  }

  // Async pre-compression exists to make the *next human message* feel fast.
  // Autonomous-room chains never wait on a human, and each chain step appends
  // enough messages (character + host + commonplace whispers) to trip the
  // staleness threshold within ~2 iterations — so the trigger re-fires the
  // cheap-LLM compression call dozens of times per turn for a cache that no
  // one inside the turn ever reads. Skip it; the next turn's first chain step
  // will fall back to sync compression on demand if no cache is available.
  if (compressionEnabled && cheapLLMSelection && builtContext.originalSystemPrompt && chat.chatType !== 'autonomous') {
    const updatedMessages = [
      ...seatConversation.messages,
      ...(content && !isContinueMode ? [{
        role: 'user' as const,
        content,
        participantId: userParticipantId,
      }] : []),
      {
        role: 'assistant' as const,
        content: cleanedResponse,
        participantId: characterParticipant.id,
      },
    ]

    const asyncBudgetInfo = calculateMaxAvailable(effectiveProfile.provider, effectiveProfile.modelName, effectiveProfile)
    const asyncCompressionTarget = Math.floor(asyncBudgetInfo.maxAvailable * CONTEXT_HISTORY_BUDGET_RATIO)

    triggerAsyncCompression({
      chatId,
      participantId: isMultiCharacter ? characterParticipant.id : undefined,
      messages: updatedMessages,
      scope: seatConversation.scope,
      systemPrompt: builtContext.originalSystemPrompt,
      compressionOptions: {
        enabled: contextCompressionSettings.enabled,
        windowSize: contextCompressionSettings.windowSize,
        compressionTargetTokens: asyncCompressionTarget,
        systemPromptTargetTokens: contextCompressionSettings.systemPromptTargetTokens,
        userId,
        characterName: character.name,
        userName: resolvedIdentity.name,
      },
      route: { chat, connectionProfile, availableProfiles: allProfiles, seatId: characterParticipant.id },
    })
  }

  const autoDetectRngInResponse = chatSettings?.autoDetectRng ?? true
  if (autoDetectRngInResponse && cleanedResponse && !turnStopped) {
    const rngPatternsInResponse = detectAndConvertRngPatterns(cleanedResponse)
    if (rngPatternsInResponse.length > 0) {
      logger.info('Auto-detected RNG patterns in assistant response', {
        chatId,
        userId,
        patternCount: rngPatternsInResponse.length,
        patterns: rngPatternsInResponse.map(p => ({ type: p.type, rolls: p.rolls, matchText: p.matchText })),
      })

      // Walk the response left-to-right so repeated dice notations anchor to
      // successive occurrences rather than all snapping to the first.
      let rngAnchorSearchFrom = 0
      for (const pattern of rngPatternsInResponse) {
        const rngContext = { userId, chatId }
        const result = await executeRngTool(
          { type: pattern.type, rolls: pattern.rolls, modifier: pattern.modifier ?? 0 },
          rngContext
        )
        const formattedResult = formatRngResults(result)

        // Place the result block right after the dice notation that triggered it.
        const matchIdx = cleanedResponse.indexOf(pattern.matchText, rngAnchorSearchFrom)
        let rngAnchor: number | undefined
        if (matchIdx >= 0) {
          rngAnchor = matchIdx + pattern.matchText.length
          rngAnchorSearchFrom = rngAnchor
        }

        const toolMessageId = crypto.randomUUID()
        const toolMessage = {
          id: toolMessageId,
          type: 'message' as const,
          role: 'TOOL' as const,
          content: JSON.stringify({
            tool: 'rng',
            initiatedBy: 'auto-detect-response',
            success: result.success,
            result: formattedResult,
            prompt: pattern.matchText,
            arguments: { type: pattern.type, rolls: pattern.rolls, modifier: pattern.modifier ?? 0 },
            ...(typeof rngAnchor === 'number' ? { anchorOffset: rngAnchor } : {}),
          }),
          createdAt: new Date().toISOString(),
          attachments: [],
        }

        await repos.chats.addMessage(chatId, toolMessage)
        toolMessages.push({
          toolName: 'rng',
          content: formattedResult,
          success: result.success,
          arguments: { type: pattern.type, rolls: pattern.rolls },
        })
      }
    }
  }

  // ============================================================================
  // Pascal trigger phrases — assistant-reply path
  // ============================================================================
  // When the chat setting is on, a custom tool whose `triggers` phrase this
  // character just said runs with its defaults, from this character's own
  // perspective (their roster, their sheet). Runs AFTER the reply is saved so
  // the announcement follows the words that caused it, and BEFORE the done
  // event so the client's post-turn refetch includes it. No in-memory splice:
  // a chained next speaker re-reads the transcript. No wardrobe announcement
  // set either — the turn's tool-execution context is already drained here.
  // A swipe never reaches this path (regenerate-swipe.service.ts), so a swipe
  // fires nothing, matching the dice. Never throws.
  if (!turnStopped) await runReplyTriggers({
    userId,
    chatId,
    chat,
    content: cleanedResponse,
    characterParticipantId: characterParticipant.id,
    characterId: character.id,
    chatSettings,
    onPosted: (msg) => safeEnqueue(controller, encodePascalResultEvent(encoder, msg)),
    effectCeiling: storyteller?.effectCeiling,
  })

  // ============================================================================
  // Carina (inline LLM queries) — assistant-markup path
  // ============================================================================
  // If the character wrote @Name: / @Name? in their response, fire the isolated
  // reference call. Mirrors the RNG-in-response block above: it runs AFTER the
  // assistant message is saved (so the answer is ordered after it) and BEFORE
  // the done event below (so the client's post-turn fetchChat() includes it).
  // The asker is this character's participant; the answer carries
  // systemSender:'carina' and is excluded from memory extraction automatically.
  if (cleanedResponse && !turnStopped) {
    await runCarinaMarkupQuery({
      userId,
      chatId,
      text: cleanedResponse,
      askerParticipantId: characterParticipant.id,
      logLabels: { detected: 'assistant response', failed: 'assistant-markup' },
      // Surface the answer live (before this turn's done event) so the Salon
      // renders the card immediately rather than at the post-turn refresh.
      onPosted: (msg, endedWithoutReason) => safeEnqueue(controller, encodeCarinaAnswerEvent(encoder, msg, endedWithoutReason)),
      effectCeiling,
    })
  }

  return closePersistedReply({
    repos,
    chatId,
    userId,
    chat,
    character,
    characterParticipant,
    userParticipantId,
    isMultiCharacter,
    assistantMessageId,
    closedCycle,
    controller,
    encoder,
    connectionProfile,
    effectiveProfile,
    chatSettings,
    participantCharacters,
    storyteller,
    done: {
      usage,
      cacheUsage,
      attachmentResults,
      toolsExecuted: toolMessages.length > 0,
      // A stopped reply was cut off by the operator, who knows it.
      endedWithoutReason: (!turnStopped && endedWithoutFinishReason(rawResponse, effectiveProfile.provider)) || undefined,
      routeTrail,
      reasoningContent: reasoningContent || null,
      reasoningSegments: rebasedReasoning,
    },
  })
}

/** What the `done` frame of a persisted reply carries beyond its ids. */
interface PersistedReplyDone {
  usage: StreamingState['usage']
  cacheUsage: StreamingState['cacheUsage']
  attachmentResults: StreamingState['attachmentResults']
  toolsExecuted: boolean
  /** The provider never said why the reply stopped (see the `done` frame). */
  endedWithoutReason?: boolean
  routeTrail: ReturnType<typeof buildRouteTrail>
  reasoningContent: string | null
  reasoningSegments: ReasoningSegment[] | null | undefined
}

interface ClosePersistedReplyOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: { id: string; status?: string }
  userParticipantId: string | null
  isMultiCharacter: boolean
  assistantMessageId: string
  closedCycle: boolean
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  connectionProfile: ConnectionProfile
  effectiveProfile: ConnectionProfile
  chatSettings: TriggerContext['chatSettings']
  participantCharacters: TriggerContext['participantCharacters']
  storyteller?: StorytellerTurnContext
  done: PersistedReplyDone
}

/**
 * Everything after a character's reply is saved: the next-speaker read, the
 * `done` frame, token accounting, and the housekeeping the reply triggers —
 * memory extraction, the context-summary fold (with the auto-title check and
 * the Lantern's scene cue) and the danger classification. Shared by a
 * generated reply (`finalizeMessageResponse`) and a scripted opener
 * (`finalizeScriptedOpener`), so the two leave the same state behind.
 */
async function closePersistedReply({
  repos,
  chatId,
  userId,
  chat,
  character,
  characterParticipant,
  userParticipantId,
  isMultiCharacter,
  assistantMessageId,
  closedCycle,
  controller,
  encoder,
  connectionProfile,
  effectiveProfile,
  chatSettings,
  participantCharacters,
  storyteller,
  done,
}: ClosePersistedReplyOptions): Promise<ProcessMessageResult> {
  const { usage } = done
  await repos.chats.update(chatId, { updatedAt: new Date().toISOString() })

  const turnInfo = await readNextSpeaker(
    repos,
    chatId,
    chat,
    character,
    characterParticipant,
    userParticipantId
  )

  safeEnqueue(controller, encodeDoneEvent(encoder, {
    messageId: assistantMessageId,
    participantId: characterParticipant.id,
    usage,
    cacheUsage: done.cacheUsage,
    attachmentResults: done.attachmentResults,
    toolsExecuted: done.toolsExecuted,
    turn: turnInfo,
    provider: effectiveProfile.provider,
    modelName: effectiveProfile.modelName,
    endedWithoutReason: done.endedWithoutReason,
    // Ride the done event so the client's optimistic message carries the trail
    // without waiting for the post-turn fetchChat().
    routeTrail: done.routeTrail,
    isSilentMessage: characterParticipant.status === 'silent' || undefined,
    // Reasoning ("thinking") for the optimistic client push — DISPLAY ONLY.
    reasoningContent: done.reasoningContent,
    reasoningSegments: done.reasoningSegments,
  }))

  // Token and cost accounting happens per provider call, in logLLMCall
  // (usage-accounting.service.ts) — every tool round-trip and failover attempt
  // of this turn has already been counted against its profile and this chat.

  let memoryExtractionQueued = false
  // A storyteller turn leaves the round's housekeeping to the round's end.
  if (chatSettings && storyteller) {
    logger.debug('Storyteller turn: housekeeping deferred to the end of the round', {
      chatId,
      roundId: storyteller.bidRecord.roundId,
    })
  } else if (chatSettings) {
    const memoryChatSettings: MemoryChatSettings = {
      cheapLLMSettings: chatSettings.cheapLLMSettings,
    }

    // Per-turn memory extraction.
    //
    // - Normal chats: fire only when the turn closes (control returns to the
    //   user). On earlier characters' finalize calls in a multi-character
    //   turn, `turnInfo.isUsersTurn` is false and we leave extraction for
    //   the last speaker. Tool / continuation cycles inside a single
    //   character's response don't toggle isUsersTurn either, so those
    //   won't trigger spurious extractions.
    // - Autonomous rooms: there's no user, so `isUsersTurn` is permanently
    //   false. Without this branch, autonomous chats would *never* extract
    //   memories. Fire on every character turn instead — each speaker is
    //   the natural extraction point.
    const isAutonomous = chat.chatType === 'autonomous'
    // - A line that turns out to be the turn's last after all (a pass, a stop
    //   or an error follows it) is covered by the chain's end
    //   (`executeTurnChain`), which reads `memoryExtractionQueued`.
    if (turnInfo.isUsersTurn || isAutonomous) {
      memoryExtractionQueued = true
      await triggerTurnMemoryExtraction(repos, {
        chatId,
        userId,
        connectionProfile,
        chatSettings: memoryChatSettings,
      })
    }

    // Autonomous rooms drive the context-summary fold themselves, from the
    // turn handler AFTER the autonomous-run-id scope closes — so the fold is
    // awaited (its writes survive the forked-child write-buffer flush instead
    // of being lost fire-and-forget) and untagged (its cheap-LLM tokens don't
    // count against the per-run budget). Running it here too would re-introduce
    // the lost fire-and-forget write, so skip it for autonomous chats.
    if (!isAutonomous) {
      await triggerContextSummaryCheck(repos, {
        chatId,
        provider: connectionProfile.provider,
        modelName: connectionProfile.modelName,
        userId,
        connectionProfile,
        chatSettings: memoryChatSettings,
      })
    }

    await triggerChatDangerClassification(repos, {
      chatId,
      userId,
      connectionProfile,
      chatSettings: memoryChatSettings,
    })

  }

  return {
    isMultiCharacter,
    hasContent: true,
    messageId: assistantMessageId,
    userParticipantId,
    isPaused: await readPauseNow(repos, chatId, chat.isPaused),
    closedCycle,
    memoryExtractionQueued,
    sceneTrackingContext: chatSettings ? {
      connectionProfile,
      memoryChatSettings: {
        cheapLLMSettings: chatSettings.cheapLLMSettings,
      },
      characterIds: Array.from(participantCharacters.values()).map(c => c.id),
    } : undefined,
  }
}

/**
 * A scripted first message (`character.firstMessage`, templated) posted as the
 * opener's line. No model produced it, so there is nothing to clean, confirm
 * or roll dice for; it is saved and then closed exactly as a generated reply
 * is (`closePersistedReply`), so the speaker is recorded, the title check is
 * scheduled and the Lantern gets its cue.
 */
export async function finalizeScriptedOpener(params: {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  chat: ChatMetadataBase
  character: Character
  characterParticipant: { id: string; status?: string }
  userParticipantId: string | null
  isMultiCharacter: boolean
  content: string
  connectionProfile: ConnectionProfile
  chatSettings: TriggerContext['chatSettings']
  participantCharacters: TriggerContext['participantCharacters']
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
}): Promise<ProcessMessageResult> {
  const { repos, chatId, character, characterParticipant } = params
  const closedCycle = await readTurnClosesCycle(repos, chatId, characterParticipant.id)
  const assistantMessageId = await saveAssistantMessage(
    repos, chatId, character, characterParticipant, params.content,
    null, null, undefined, [], [],
  )
  logger.info('Scripted opener posted', { chatId, characterId: character.id, messageId: assistantMessageId })
  return closePersistedReply({
    ...params,
    assistantMessageId,
    closedCycle,
    effectiveProfile: params.connectionProfile,
    done: {
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      toolsExecuted: false,
      routeTrail: null,
      reasoningContent: null,
      reasoningSegments: null,
    },
  })
}

/**
 * Whether a turn by `participantId` would complete the chat's current cycle,
 * judged against the persisted cycle as it stands now (before the turn is
 * recorded). A failed read answers false: a missed stop costs Turns mode one
 * extra round, never a turn.
 */
export async function readTurnClosesCycle(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  participantId: string,
): Promise<boolean> {
  try {
    const fresh = await repos.chats.findById(chatId)
    if (!fresh) return false
    const closes = turnClosesCycle(participantId, fresh.participants, fresh.spokenThisCycleParticipantIds)
    logger.debug('Cycle-close check for turn', { chatId, participantId, closes })
    return closes
  } catch (error) {
    logger.warn('Cycle-close check failed; treating the cycle as open', {
      chatId,
      participantId,
      error: getErrorMessage(error),
    })
    return false
  }
}

/**
 * A storyteller round's housekeeping, run once after its last speaking turn:
 * memory extraction, the context-summary fold (and with it the auto-title
 * check) and the danger classification — what each turn of a rotation chain
 * triggers from the finalizer, but once for the whole round, not once per
 * concurrent turn.
 */
export async function runStorytellerRoundHousekeeping(
  repos: ReturnType<typeof getRepositories>,
  params: {
    chatId: string
    userId: string
    connectionProfile: ConnectionProfile
    memoryChatSettings: MemoryChatSettings
  }
): Promise<void> {
  const { chatId, userId, connectionProfile, memoryChatSettings } = params
  logger.debug('Storyteller round housekeeping', { chatId })
  await triggerTurnMemoryExtraction(repos, {
    chatId,
    userId,
    connectionProfile,
    chatSettings: memoryChatSettings,
  })
  await triggerContextSummaryCheck(repos, {
    chatId,
    provider: connectionProfile.provider,
    modelName: connectionProfile.modelName,
    userId,
    connectionProfile,
    chatSettings: memoryChatSettings,
  })
  await triggerChatDangerClassification(repos, {
    chatId,
    userId,
    connectionProfile,
    chatSettings: memoryChatSettings,
  })
}

/**
 * Save assistant message to the chat and link tool/image artifacts.
 */
export async function saveAssistantMessage(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  character: { id: string; name: string },
  characterParticipant: { id: string; status?: string },
  content: string,
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null,
  rawResponse: unknown,
  thoughtSignature: string | undefined,
  generatedImagePaths: GeneratedImage[],
  toolMessages: ToolMessage[],
  preGeneratedMessageId?: string,
  provider?: string,
  modelName?: string,
  whisperContext?: ToolWhisperContext,
  // Reasoning ("thinking") for DISPLAY ONLY — persisted so the Salon can show
  // it; never re-fed to any model. See ReasoningSegment.
  reasoningContent?: string | null,
  reasoningSegments?: ReasoningSegment[] | null,
  // Answer-confirmation results (undefined fields are omitted — no field written).
  confirmation?: {
    confirmed?: boolean | null
    confirmationRevised?: boolean | null
    confirmationNotes?: string | null
    confirmationOriginalContent?: string | null
  },
  // The turn's route trail — every profile tried, in order. NULL (the common
  // case) when nothing failed; see buildRouteTrail in ./route-trail.
  routeTrail?: RouteAttempt[] | null
): Promise<string> {
  // A check "ran" whenever a verdict (incl. null) was assigned. Persisted as a
  // real 1 so a reload can tell "unverified" from "never checked" (both leave
  // `confirmed` as SQL NULL).
  const confirmationChecked = confirmation?.confirmed !== undefined ? true : undefined
  const assistantMessageId = preGeneratedMessageId || crypto.randomUUID()
  const assistantAttachments = generatedImagePaths.map(img => img.id)

  const assistantMessage = {
    id: assistantMessageId,
    type: 'message' as const,
    role: 'ASSISTANT' as const,
    content,
    createdAt: new Date().toISOString(),
    tokenCount: usage?.totalTokens || null,
    promptTokens: usage?.promptTokens || null,
    completionTokens: usage?.completionTokens || null,
    rawResponse: (rawResponse as Record<string, unknown>) || null,
    attachments: assistantAttachments,
    thoughtSignature: thoughtSignature || null,
    reasoningContent: reasoningContent || null,
    reasoningSegments: reasoningSegments && reasoningSegments.length > 0 ? reasoningSegments : null,
    participantId: characterParticipant.id,
    provider: provider || null,
    modelName: modelName || null,
    routeTrail: routeTrail ?? null,
    isSilentMessage: characterParticipant.status === 'silent' || null,
    // Only include confirmation keys that were actually resolved, so an
    // untouched turn writes no confirmation fields at all.
    ...(confirmation?.confirmed !== undefined ? { confirmed: confirmation.confirmed } : {}),
    ...(confirmationChecked !== undefined ? { confirmationChecked } : {}),
    ...(confirmation?.confirmationRevised !== undefined ? { confirmationRevised: confirmation.confirmationRevised } : {}),
    ...(confirmation?.confirmationNotes !== undefined ? { confirmationNotes: confirmation.confirmationNotes } : {}),
    ...(confirmation?.confirmationOriginalContent !== undefined ? { confirmationOriginalContent: confirmation.confirmationOriginalContent } : {}),
  }

  await repos.chats.addMessage(chatId, assistantMessage)

  if (toolMessages.length > 0) {
    await saveToolMessages(
      repos,
      chatId,
      toolMessages,
      generatedImagePaths,
      character.id,
      characterParticipant.id,
      whisperContext
    )
  }

  for (const imageId of assistantAttachments) {
    try {
      // The message as a subject of the picture's link (refactor 4.17 Phase
      // 7; the only record of it since Phase 8 part 2, no `files` row edit)
      const filed = await linkStoreTakesWrites(imageId, 'message-finalizer')
      if (filed) await repos.docMountLinkMeta.addSubject(imageId, assistantMessageId)
      logger.debug(filed ? 'Filed a picture for its assistant message' : 'A picture is not filed for its message: its store takes no write', { imageId, messageId: assistantMessageId })
    } catch (error) {
      logger.warn('Failed to link image to assistant message', {
        imageId,
        error: getErrorMessage(error),
      })
    }
  }

  return assistantMessageId
}

/**
 * {@link calculateNextSpeaker} for a reply that is saved: a failed read must not
 * report the turn as failed, or it is asked for again. The floor is named as
 * nobody's and the turn as not over; the chain's end queues its memories.
 */
async function readNextSpeaker(...args: Parameters<typeof calculateNextSpeaker>): Promise<NextSpeakerInfo> {
  try {
    return await calculateNextSpeaker(...args)
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[MessageFinalizer] Could not read who speaks next; the reply stands', {
      chatId: args[1],
      error: getErrorMessage(error),
    })
    return { nextSpeakerId: null, reason: 'unreadable', cycleComplete: false, isUsersTurn: false }
  }
}

/**
 * Calculate the next speaker state for multi-character chats.
 */
export async function calculateNextSpeaker(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  chat: ChatMetadataBase,
  character: Character,
  characterParticipant: { id: string },
  userParticipantId: string | null
): Promise<NextSpeakerInfo> {
  const updatedMessages = await repos.chats.getMessages(chatId)
  const messageEvents = updatedMessages.filter(
    (m): m is typeof m & { type: 'message' } => m.type === 'message'
  ) as unknown as MessageEvent[]

  // Re-read the chat so spokenThisCycleParticipantIds reflects the most
  // recent persistence (the orchestrator updates this field after each save).
  const freshChat = await repos.chats.findById(chatId)
  const turnState = calculateTurnStateFromHistory({
    messages: messageEvents,
    participants: chat.participants,
    userParticipantId,
    spokenThisCycleParticipantIds: freshChat?.spokenThisCycleParticipantIds ?? chat.spokenThisCycleParticipantIds,
    cycleOrderParticipantIds: freshChat?.cycleOrderParticipantIds ?? chat.cycleOrderParticipantIds,
    // Whoever the operator has queued goes before the rotation, as in the chain.
    turnQueue: (freshChat ?? chat).turnQueue,
  })

  // Every present seat, user-driven ones included — the rotation is drawn from
  // their talkativeness. The character who just spoke is seeded from the copy
  // already in hand rather than re-read.
  const charactersMap = await loadRoomCharacters(repos, chat.participants, {
    preloaded: [character],
  })

  // Draw the cycle's rotation if this answer spent the last one, so the "who is
  // next" this reports is the same seat the chain will actually call on.
  turnState.cycleOrder = await resolveCycleOrder(
    repos,
    { id: chatId, participants: chat.participants },
    charactersMap,
    turnState,
  )

  const nextSpeakerResult = selectNextSpeaker(
    chat.participants,
    charactersMap,
    turnState,
    userParticipantId,
    chat.impersonatingParticipantIds
  )

  // A lone character who has answered hands the floor back to the operator —
  // the orchestrator stops the chain on the same rule — so the turn closes
  // here, and the turn-close work (memory extraction) runs (#225). An
  // autonomous room never pauses for a user.
  const loneAnswered = loneCharacterHasAnswered({
    reason: nextSpeakerResult.reason,
    nextSpeakerId: nextSpeakerResult.nextSpeakerId,
    lastSpeakerId: turnState.lastSpeakerId,
    isAllLLM: isAllLLMChat(chat.participants),
    userParticipantId,
    hasUserMessages: messageEvents.some(m => m.role === 'USER'),
    neverPauseForUser: chat.chatType === 'autonomous',
  })
  if (loneAnswered) {
    logger.debug('[MessageFinalizer] Lone character has answered; turn closes for the operator', {
      chatId,
      participantId: nextSpeakerResult.nextSpeakerId,
    })
  }

  // A queued seat is named as `queue` whoever plays it; one the operator plays
  // stops the chain for them all the same.
  const nextSeat = chat.participants.find(p => p.id === nextSpeakerResult.nextSpeakerId)
  const queuedForOperator =
    nextSpeakerResult.reason === 'queue' && !!nextSeat && isUserDrivenSeat(nextSeat, chat.impersonatingParticipantIds)
  logger.debug('[MessageFinalizer] Next speaker worked out', {
    chatId,
    nextSpeakerId: nextSpeakerResult.nextSpeakerId,
    reason: nextSpeakerResult.reason,
    queued: turnState.queue.length,
    queuedForOperator,
  })

  return {
    nextSpeakerId: nextSpeakerResult.nextSpeakerId,
    reason: nextSpeakerResult.reason,
    cycleComplete: nextSpeakerResult.cycleComplete,
    isUsersTurn: isUsersTurn(nextSpeakerResult) || loneAnswered || queuedForOperator,
  }
}
