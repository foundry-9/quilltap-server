/**
 * Console engine — one turn of a console conversation (Calliope Live, Spec J
 * decision 2).
 *
 * Character-less and memory-free: the operator's message is stored, the
 * persona's model answers through the shared agent loop, and the transcript is
 * the only thing kept. What is the persona's — prompt, tools, ceiling,
 * attachment folder, fallback model, turn budget, how its answer is stored —
 * comes from a `ConsolePersona` (`./persona.ts`); Brahma is the first
 * (`lib/services/brahma-console/orchestrator.service.ts`).
 *
 *  - No character: no identity, personality, wardrobe, avatar, roleplay
 *    templates, scene state, or Concierge. One synthetic assistant voice.
 *  - No persistent memory: `triggerTurnMemoryExtraction` is NEVER called. The
 *    only persistence is the chat transcript itself.
 *  - No page awareness: no help-doc resolution, no current-page context.
 *
 * The connection profile (model) is read from `chat.consoleConnectionProfileId`
 * each turn, so switching the model mid-conversation simply continues the same
 * chat with the new engine. The stream is stream frames
 * (`lib/chat/stream-frames.ts`), written through the Salon's encoders.
 *
 * A turn runs under a turn-control handle (`lib/chat/turn-control.ts`), so the
 * operator's Stop and the lock reach it in the same way. It does not depend on
 * its client: when that goes away, the turn still runs to its end.
 *
 * @module lib/services/console-engine/engine
 */

import { newWardrobeTurnContainers } from '@/lib/wardrobe/turn-containers'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { describeProfileApiKeyFailure, resolveConnectionProfileApiKey } from '@/lib/services/api-key.service'
import type { ChatMetadata, ConnectionProfile, MessageEvent } from '@/lib/schemas/types'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import {
  encodeContentChunk,
  encodeReasoningChunk,
  encodeDoneEvent,
  encodeErrorEvent,
  safeEnqueue,
  safeClose,
} from '@/lib/services/chat-message/streaming.service'
import { saveToolMessages } from '@/lib/services/chat-message/tool-execution.service'
import type { ThreadedMessage } from '@/lib/services/chat-message/tool-call-threading'
import { buildConversationMessages } from '@/lib/services/chat-message/context-builder.service'
import {
  appendAgentModeInstructions,
  buildLoopToolModeInstructions,
  resolveLoopUsesTextBlockTools,
  runToolLoopCore,
} from '@/lib/services/agent-loop/tool-loop-core'
import { stripTextBlockMarkersFromResponse } from '@/lib/services/chat-message/pseudo-tool.service'
import { stripUnfinishedTextBlock } from '@/lib/tools/legacy/text-block-parser'
import { triggerContextSummaryCheck } from '@/lib/services/chat-message/memory-trigger.service'
import { resolveToolResultVerbatimTurns } from '@/lib/llm/connection-profile-utils'
import { applyImageTransportBudget } from '@/lib/chat/image-transport-budget'
import { fitHistoryToWindow } from '@/lib/services/chat-message/turn-fit'
import { learnContextWindow } from '@/lib/llm/model-context-data'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import type { FallbackResult, ImageDescriptionOptions } from '@/lib/chat/file-attachment-fallback'
import { loadConsoleTurnAttachments, composeAttachmentContent } from './turn-attachments'
import { researchGuardFor } from './loop-guard'
import type { ConsolePersona, ConsoleRepos, ConsoleTurnPlanBase } from './persona'
import { profileAllowsTools } from './tool-profile'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getErrorMessage } from '@/lib/error-utils'
import { currentTurnStopSignal, isCurrentTurnStopped, runWithTurnControl } from '@/lib/chat/turn-control'
import { isCurrentRunStopped, runDetached, RunStoppedError } from '@/lib/process/stoppable-runs'

const logger = createServiceLogger('ConsoleEngine')

/** Options for sending a console message. */
export interface ConsoleSendOptions {
  /** User message content */
  content: string
  /** Optional attachment ids (mount-file link ids in the persona's folder) */
  fileIds?: string[]
  /**
   * Descriptions the picture gate already made for this turn's pictures, by
   * attachment id (`pictureConsent` personas). The turn reuses them and never
   * asks a describer about those pictures again.
   */
  describedPictures?: ReadonlyMap<string, FallbackResult>
}

/**
 * The connection profile a console conversation talks to: the one pinned on
 * the chat (`consoleConnectionProfileId`) when the user owns it, else the
 * persona's own fallback. Null when neither resolves.
 */
export async function resolveConsoleConnectionProfile<Plan extends ConsoleTurnPlanBase>(
  repos: ConsoleRepos,
  consoleConnectionProfileId: string | null | undefined,
  persona: Pick<ConsolePersona<Plan>, 'defaultConnectionProfile'>,
): Promise<ConnectionProfile | null> {
  if (consoleConnectionProfileId) {
    const pinned = await repos.connections.findById(consoleConnectionProfileId)
    if (pinned) return pinned
  }
  return persona.defaultConnectionProfile(repos)
}

/**
 * Why a persona will not run on a connection profile, or null when it will.
 * The one place that decides it: the engine asks before a turn, and a
 * persona's routes ask before pinning a profile on a conversation.
 */
export function consoleProfileRefusal<Plan extends ConsoleTurnPlanBase>(
  persona: Pick<ConsolePersona<Plan>, 'requiresTools' | 'label'>,
  connectionProfile: Pick<ConnectionProfile, 'allowToolUse'>,
): string | null {
  if (persona.requiresTools && !profileAllowsTools(connectionProfile)) {
    return `The ${persona.label} does its work with tools, and this connection profile has tool use switched off. Choose another profile, or allow tool use on this one.`
  }
  return null
}

/** What a console route gets when it asks for a profile to pin. */
export type ConsolePinnedProfileResult =
  | { ok: true; profile: ConnectionProfile }
  | { ok: false; message: string }

/**
 * The connection profile a persona's route may pin on a conversation (opening
 * one, or switching its model): the profile asked for, when the user owns it;
 * with none asked for and a `fallback` given, the persona's own fallback
 * (`defaultConnectionProfile`), or the fallback's `noProfileMessage` when there
 * is none. Either way the persona must run on it (`consoleProfileRefusal`). A
 * failure carries the sentence the route answers with (a 400).
 */
export async function resolveConsolePinnedProfile<Plan extends ConsoleTurnPlanBase>(
  persona: Pick<ConsolePersona<Plan>, 'requiresTools' | 'label' | 'defaultConnectionProfile'>,
  repos: ConsoleRepos,
  requestedProfileId: string | null | undefined,
  fallback?: { noProfileMessage: string },
): Promise<ConsolePinnedProfileResult> {
  let profile: ConnectionProfile | null
  if (requestedProfileId || !fallback) {
    profile = requestedProfileId ? await repos.connections.findById(requestedProfileId) : null
    if (!profile) {
      logger.debug('Console profile to pin not found for user', { persona: persona.label, requestedProfileId: requestedProfileId ?? null })
      return { ok: false, message: 'Connection profile not found' }
    }
  } else {
    profile = await persona.defaultConnectionProfile(repos)
    if (!profile) {
      logger.debug('Console has no profile to fall back on', { persona: persona.label })
      return { ok: false, message: fallback.noProfileMessage }
    }
  }
  const refusal = consoleProfileRefusal(persona, profile)
  if (refusal) {
    logger.debug('Console profile refused: profile allows no tools', { persona: persona.label, profileId: profile.id })
    return { ok: false, message: refusal }
  }
  logger.debug('Console profile resolved for pinning', {
    persona: persona.label,
    profileId: profile.id,
    requested: !!requestedProfileId,
  })
  return { ok: true, profile }
}

/**
 * Send a message in a persona's console conversation and stream the reply.
 */
export async function runConsoleTurn<Plan extends ConsoleTurnPlanBase>(
  persona: ConsolePersona<Plan>,
  repos: ConsoleRepos,
  chatId: string,
  userId: string,
  options: ConsoleSendOptions,
): Promise<ReadableStream<Uint8Array>> {
  // Frames (`lib/chat/stream-frames.ts`) through the Salon's encoders.
  const encoder = new TextEncoder()

  return new ReadableStream({
    async start(controller) {
      const turn = async (): Promise<void> => {
        const chat = await repos.chats.findById(chatId)
        if (!chat) throw new Error('Chat not found')
        if (chat.chatType !== persona.chatType) throw new Error(`Not a ${persona.label} chat`)

        // Save the user message
        const userMessage: MessageEvent = {
          type: 'message',
          id: crypto.randomUUID(),
          role: 'USER',
          content: options.content,
          attachments: options.fileIds ?? [],
          createdAt: new Date().toISOString(),
        }
        await repos.chats.addMessage(chatId, userMessage)

        // Resolve the active connection profile (model)
        const connectionProfile = await resolveConsoleConnectionProfile(
          repos,
          chat.consoleConnectionProfileId,
          persona,
        )
        if (!connectionProfile) {
          throw new Error('No connection profile available. Add a connection profile first.')
        }
        const refusal = consoleProfileRefusal(persona, connectionProfile)
        if (refusal) {
          logger.debug('Console turn refused: profile allows no tools', {
            persona: persona.label,
            chatId,
            profileId: connectionProfile.id,
          })
          throw new Error(refusal)
        }

        await processConsoleResponse(persona, repos, chat, userId, connectionProfile, controller, encoder, userMessage.id, options.describedPictures)

        // Fire async background tasks — context-summary check (for auto-titling
        // of the past-chats list) and cost tracking. NEVER memory extraction:
        // a console forms no persistent memories.
        // A stopped turn asks no further model.
        if (!isCurrentTurnStopped()) {
          runDetached('console-after-turn', () => triggerAsyncTasks(repos, chatId, userId, connectionProfile))
        }

        safeClose(controller)
      }

      try {
        // A run the operator or the lock can stop: what streamed is kept as the reply.
        await runWithTurnControl(chatId, turn, {
          label: `console:${persona.surface}`,
          close: () => safeClose(controller),
        })
      } catch (error) {
        logger.error('Console message error', {
          persona: persona.label,
          chatId,
          error: getErrorMessage(error),
        })
        try {
          safeEnqueue(controller, encodeErrorEvent(
            encoder,
            getErrorMessage(error, 'Failed to process message'),
            'fatal_error',
            ''
          ))
        } catch { /* stream may already be closed */ }
        safeClose(controller)
      }
    },
    cancel() {
      logger.debug('Console client went away; the turn goes on without it', { persona: persona.label, chatId })
    },
  })
}

/**
 * Run the single-turn, character-less agent loop and stream the response.
 */
async function processConsoleResponse<Plan extends ConsoleTurnPlanBase>(
  persona: ConsolePersona<Plan>,
  repos: ConsoleRepos,
  chat: ChatMetadata,
  userId: string,
  connectionProfile: ConnectionProfile,
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  currentMessageId: string,
  describedPictures?: ReadonlyMap<string, FallbackResult>,
): Promise<void> {
  const chatId = chat.id
  const plan = persona.planTurn(chat)
  logger.debug('Console turn plan', {
    persona: persona.label,
    chatId,
    plan,
  })

  // Resolve the API key (providers that require one, and those that merely
  // accept one — see Bug 81)
  const keyResolution = await resolveConnectionProfileApiKey(repos, connectionProfile)
  if (!keyResolution.ok) {
    throw new Error(describeProfileApiKeyFailure(keyResolution.reason))
  }
  const apiKey = keyResolution.apiKey

  // The persona's tool slate. Web search & curl flow from the profile /
  // installed plugins exactly as elsewhere.
  const { tools, modelSupportsNativeTools, useNativeWebSearch, offer: toolOffer, pluginToolEffects } = await persona.buildTools({
    connectionProfile,
    userId,
    plan,
  })

  // Determine tool mode (native vs pseudo-tool). As with help-chat, anything
  // that would resolve to simple-json is downgraded to text-block.
  const useTextBlockTools = resolveLoopUsesTextBlockTools(connectionProfile, modelSupportsNativeTools)

  // Build tool instructions
  let toolInstructions = buildLoopToolModeInstructions({
    useTextBlockTools,
    toolCount: tools.length,
    textBlockOptions: () => persona.textBlockToolOptions({ connectionProfile, plan }),
  })

  // Agent mode instructions (always enabled). The turn budget is the
  // persona's; the loop's stuck guard still stops a repeating loop well
  // before this cap.
  const maxAgentTurns = await persona.maxAgentTurns()
  toolInstructions = appendAgentModeInstructions(toolInstructions, maxAgentTurns, plan.agentKind)

  const systemPrompt = await persona.buildSystemPrompt({
    repos,
    userId,
    chat,
    connectionProfile,
    toolInstructions,
    plan,
  })

  // Load conversation history (full transcript, no compression) and thread it
  // through the SAME builder the Salon uses, so a prior turn's tool activity is
  // replayed in a form the model can actually follow: each stored TOOL message
  // becomes a `[Tool Result: …]` user message (elided after the profile's
  // toolResultVerbatimTurns), rather
  // than a bare `tool`-role message bound to no call. Without this the model
  // can't tell it already ran a query and re-runs it — the console's loop bug.
  const messages = await repos.chats.getMessages(chatId)
  const { conversationMessages: history } = buildConversationMessages(
    messages,
    false,
    resolveToolResultVerbatimTurns(connectionProfile),
  )

  // Attachments on the operator's messages, through the Salon's own loaders:
  // this turn's images as uploads, earlier turns' as re-hydrated.
  const attachmentPayloads = await loadConsoleTurnAttachments({
    messages,
    currentMessageId,
    connectionProfile,
    repos,
    userId,
    chatId,
  })

  let conversationMessages: Array<ThreadedMessage & { attachments?: unknown[] }> = [
    { role: 'system', content: systemPrompt },
    // Drop the empty assistant turns the console persists for each tool
    // iteration (kept for the tool-card UI) — they carry no text and the tool
    // result already follows as user-readable context. Lowercase the builder's
    // USER/ASSISTANT roles to the provider wire form.
    ...history
      .filter((m) => !(m.role === 'ASSISTANT' && !m.content?.trim()))
      .map((m) => {
        const payload = m.role === 'USER' && m.id ? attachmentPayloads.get(m.id) : undefined
        if (!payload) return { role: m.role.toLowerCase(), content: m.content }
        return {
          role: 'user',
          content: composeAttachmentContent(m.content, payload),
          ...(payload.attachments.length > 0 ? { attachments: payload.attachments } : {}),
        }
      }),
  ]

  // One transport budget for every image on the request — capability, the
  // profile's image cap and the byte budget; an image the model cannot see is
  // described or omitted there. The profile is read per turn, so switching to
  // a model without vision just works.
  //
  // A persona that asks before a picture goes to a describer (`pictureConsent`)
  // has had this turn's pictures described by the picture gate already; the
  // budget reuses those. Every other picture gets a note and is never put to a
  // describer: one from an earlier message (no one named a describer for it
  // this time), and one from this message the gate left alone because the
  // model reads pictures — the budget may still find it over the profile's
  // image cap or byte budget, and the composer named no describer for it
  // (#679). The single-attempt option stays as a backstop.
  if (attachmentPayloads.size > 0) {
    const describeOptions: ImageDescriptionOptions = persona.pictureConsent
      ? {
          chatId,
          singleAttempt: { tried: [] },
          described: withUnconsentedPictureNotes(describedPictures, attachmentPayloads, currentMessageId),
        }
      : { chatId }
    logger.debug('Console turn applying the image transport budget', {
      persona: persona.label,
      chatId,
      pictureConsent: !!persona.pictureConsent,
      describedByGate: describedPictures?.size ?? 0,
      describedOrNoted: describeOptions.described?.size ?? 0,
    })
    conversationMessages = (await applyImageTransportBudget(conversationMessages, connectionProfile, {
      repos,
      userId,
      logContext: { chatId, surface: persona.surface },
      describeOptions,
    })).messages
  }

  // The console sends its whole transcript, uncompressed. When that has
  // outgrown the model's window the oldest turns are left out of the request
  // (#771); the stored conversation is untouched.
  await learnContextWindow(connectionProfile.provider, connectionProfile.modelName, connectionProfile, currentTurnStopSignal())
  const fittedHistory = fitHistoryToWindow({
    messages: conversationMessages,
    toolSchemaTokens: !useTextBlockTools && modelSupportsNativeTools && tools.length > 0
      ? countToolSchemaTokens(tools, connectionProfile.provider)
      : 0,
    profile: connectionProfile,
  })
  if (fittedHistory.droppedMessages > 0) {
    logger.info('Console turn left its oldest messages out to fit the model context window', {
      persona: persona.label,
      chatId,
      model: connectionProfile.modelName,
      droppedMessages: fittedHistory.droppedMessages,
      sentMessages: fittedHistory.messages.length,
      estimatedInputTokens: fittedHistory.fit.estimatedInputTokens,
      safeInputLimit: fittedHistory.fit.safeInputLimit,
    })
    conversationMessages = fittedHistory.messages
  } else {
    logger.debug('Console transcript fits the model context window whole', {
      persona: persona.label,
      chatId,
      estimatedInputTokens: fittedHistory.fit.estimatedInputTokens,
      safeInputLimit: fittedHistory.fit.safeInputLimit,
    })
  }

  // Reasoning ("thinking") accumulators — DISPLAY ONLY. Each agent turn is its
  // own streamMessage call, so the provider's cumulative `reasoningContent`
  // resets per turn; we fold completed turns into `priorReasoning` and emit the
  // growing `runReasoning` so the client watches one continuous chain and the
  // saved messages keep the whole thing. `unsavedReasoning` is the reasoning
  // not yet attached to a persisted message: each intermediate tool-call turn
  // takes what precedes it, so the transcript interleaves thinking with the
  // tool cards it led to; the final answer takes the remainder.
  let priorReasoning = ''
  let runReasoning = ''
  let unsavedReasoning = ''
  // The prose of the model call in progress: all there is of a reply that is
  // stopped. Earlier calls' prose is on their own saved messages.
  let streamedText = ''

  // The research kit's soft guards (checkpoint, declared sufficiency, repeated
  // miss, repeated error) — only for the research kinds. Each adds one message
  // to the next model call; none ends the run.
  const researchGuard = researchGuardFor(plan.agentKind, { maxAgentTurns, surface: persona.surface })

  // The agent loop (shared with the one-shot loop). The console streams the
  // model's text and reasoning as it comes and persists every tool turn.
  const loop = await runToolLoopCore({
    messages: conversationMessages,
    connectionProfile,
    apiKey,
    userId,
    chatId,
    tools,
    modelSupportsNativeTools,
    useTextBlockTools,
    // The profile's native web search, unless the persona shut the web
    // (`buildTools` decides; see `lib/llm/native-web-search.ts`).
    useNativeWebSearch,
    maxAgentTurns,
    agentKind: plan.agentKind,
    researchGuard,
    stuckNudge: plan.stuckNudge,
    // Execute the tools under the turn's offer and ceiling, for the surface
    // the persona names. Built per step: each gets fresh wardrobe containers.
    toolContext: (): ToolExecutionContext => {
      const toolContext: ToolExecutionContext = {
        chatId,
        userId,
        ...persona.toolContext(plan),
        toolOffer,
        ...(plan.effectCeiling ? { effectCeiling: plan.effectCeiling } : {}),
        pluginToolEffects,
        ...newWardrobeTurnContainers(),
      }
      return toolContext
    },
    controller,
    encoder,
    statusContext: { characterName: persona.label, characterId: '' },
    signal: currentTurnStopSignal(),
    logLabel: persona.surface,
    hooks: {
      // Live-forward reasoning: the run-level cumulative chain, which the
      // client replaces rather than appends. DISPLAY ONLY.
      onReasoning: (turnReasoning) => {
        runReasoning = priorReasoning + turnReasoning
        safeEnqueue(controller, encodeReasoningChunk(encoder, runReasoning))
      },
      onContent: (text) => {
        streamedText += text
        safeEnqueue(controller, encodeContentChunk(encoder, text))
      },
      // Fold this turn's reasoning into the run-level chain so the next turn's
      // cumulative thinking appends after it rather than overwriting it.
      onModelCallEnd: ({ reasoning: turnReasoning }) => {
        if (turnReasoning.trim()) {
          priorReasoning = `${runReasoning}\n\n`
          unsavedReasoning = unsavedReasoning ? `${unsavedReasoning}\n\n${turnReasoning}` : turnReasoning
        }
      },
      onSubmitFinalContent: (content) => {
        safeEnqueue(controller, encodeContentChunk(encoder, content))
      },
      onStuck: ({ turn, duplicateCount, staleIterations, toolCalls }) => {
        logger.warn('Console agent stuck in tool call loop, forcing final response', {
          persona: persona.label,
          chatId,
          turn,
          duplicateCount,
          staleIterations,
          toolNames: toolCalls.map(tc => tc.name),
        })
      },
      // Save the assistant message carrying the tool calls (content-only; the
      // console renders the tool cards from the TOOL messages saved below).
      beforeToolStep: async ({ turn, toolCalls, response, usage: streamUsage }) => {
        const assistantMessage: MessageEvent = {
          type: 'message',
          id: crypto.randomUUID(),
          role: 'ASSISTANT',
          content: response,
          provider: connectionProfile.provider,
          modelName: connectionProfile.modelName,
          promptTokens: streamUsage?.promptTokens,
          completionTokens: streamUsage?.completionTokens,
          tokenCount: (streamUsage?.promptTokens || 0) + (streamUsage?.completionTokens || 0),
          attachments: [],
          // Reasoning that led to these calls — DISPLAY ONLY, never re-fed to a
          // model. Rendered just before this turn's tool cards.
          reasoningContent: unsavedReasoning.trim() || null,
          createdAt: new Date().toISOString(),
        }
        await repos.chats.addMessage(chatId, assistantMessage)
        logger.debug('Console saved tool-call turn', {
          persona: persona.label,
          chatId,
          turn,
          reasoningChars: unsavedReasoning.length,
          toolCount: toolCalls.length,
        })
        unsavedReasoning = ''
        streamedText = ''
      },
      afterToolResults: async (toolResult) => {
        await saveToolMessages(
          repos,
          chatId,
          toolResult.toolMessages,
          toolResult.generatedImagePaths,
        )
      },
    },
  }).catch((error: unknown) => {
    if (error instanceof RunStoppedError) return { kind: 'aborted' as const }
    throw error
  })
  // Stopped, by the operator or by the lock. As with a stopped Salon turn, what
  // reached the screen is the reply, and the thinking goes.
  if (loop.kind !== 'done') {
    const kept = (useTextBlockTools ? stripTextBlockMarkersFromResponse(stripUnfinishedTextBlock(streamedText)) : streamedText).trim()
    const byLock = isCurrentRunStopped()
    logger.info('Console turn stopped; keeping what streamed', {
      persona: persona.label,
      chatId,
      by: byLock ? 'lock' : 'operator',
      chars: kept.length,
    })
    if (!kept) {
      // The operator knows why the reply ended; a lock has to say so.
      if (byLock) throw new RunStoppedError()
      return
    }
    const stoppedMessage: MessageEvent = {
      type: 'message',
      id: crypto.randomUUID(),
      role: 'ASSISTANT',
      content: kept,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      attachments: [],
      createdAt: new Date().toISOString(),
    }
    await repos.chats.addMessage(chatId, stoppedMessage)
    safeEnqueue(controller, encodeDoneEvent(encoder, {
      messageId: stoppedMessage.id,
      usage: null,
      cacheUsage: null,
      attachmentResults: null,
      toolsExecuted: false,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
    }))
    return
  }

  const agentTurnCount = loop.turns
  const lastToolResultText = loop.lastToolResultText
  const totalUsage = { promptTokens: loop.usage.promptTokens, completionTokens: loop.usage.completionTokens }
  let fullResponse = loop.response

  // Budget-exhaustion salvage (Bug 47). The forced final turn (pushed at
  // `agentTurnCount === maxAgentTurns`) executes no tools, so a model that
  // answers it with yet another native tool call instead of
  // `submit_final_response` leaves `fullResponse` empty — native tool calls
  // carry no prose. Without this, the run would end having spent real API budget
  // with NO assistant message and NO `done` event: a silent hang that looks
  // exactly like a crash. The persona words a short notice (folding in the
  // last tool result where that suits it) so a run that did work always
  // finalises with something and always signals completion below.
  // A run can also end empty before the budget is spent — a model whose reply
  // ran out of output allowance answers with nothing — and the notice must not
  // claim a spent budget then.
  let salvaged = false
  if (!fullResponse.trim()) {
    salvaged = true
    const cause = agentTurnCount >= maxAgentTurns ? 'budget' : 'empty'
    fullResponse = persona.salvageMessage({ maxAgentTurns, lastToolResultText, plan, cause })
    logger.warn(
      cause === 'budget'
        ? 'Console exhausted its turn budget without a final response'
        : 'Console run ended with an empty answer before its turn budget',
      {
        persona: persona.label,
        chatId,
        maxAgentTurns,
        turns: agentTurnCount,
        cause,
        hadToolData: !!lastToolResultText,
      },
    )
    safeEnqueue(controller, encodeContentChunk(encoder, fullResponse))
  }

  // The model's own answer, from a provider that always says why it stopped and
  // did not: the client says it may be missing its ending (#1107).
  const endedWithoutReason = !salvaged && loop.endedWithoutReason

  // The answer as the persona stores it (a mark, a light normalisation).
  const answer = persona.finishAnswer({ text: fullResponse, salvaged, plan })
  fullResponse = answer.content

  // Save the final assistant message
  if (fullResponse) {
    const assistantMessage: MessageEvent = {
      type: 'message',
      id: crypto.randomUUID(),
      role: 'ASSISTANT',
      content: fullResponse,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      promptTokens: totalUsage.promptTokens,
      completionTokens: totalUsage.completionTokens,
      tokenCount: totalUsage.promptTokens + totalUsage.completionTokens,
      attachments: [],
      // Reasoning ("thinking") since the last tool-call turn — DISPLAY ONLY,
      // never re-fed to a model. Earlier turns' reasoning rides on their own
      // (tool-call) assistant messages, interleaved with the tool cards.
      reasoningContent: unsavedReasoning.trim() || null,
      ...(answer.systemKind ? { systemKind: answer.systemKind } : {}),
      createdAt: new Date().toISOString(),
    }
    await repos.chats.addMessage(chatId, assistantMessage)
    logger.debug('Console saved final message', {
      persona: persona.label,
      chatId,
      systemKind: answer.systemKind ?? null,
      salvaged,
      endedWithoutReason,
      chars: fullResponse.length,
      turns: agentTurnCount,
      guardsFired: researchGuard?.history ?? [],
    })

    // Tokens and cost were accounted per call in logLLMCall
    // (usage-accounting.service.ts).
    safeEnqueue(controller, encodeDoneEvent(encoder, {
      messageId: assistantMessage.id,
      usage: totalUsage,
      cacheUsage: null,
      attachmentResults: null,
      toolsExecuted: agentTurnCount > 1,
      endedWithoutReason: endedWithoutReason || undefined,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      reasoningContent: runReasoning.trim() || null,
      systemKind: answer.systemKind ?? null,
    }))
  }
}

/** What stands in, on a `pictureConsent` persona's turn, for a picture from an earlier message its model cannot read. */
export const EARLIER_PICTURE_NOTE = 'This picture came with an earlier message. It is not sent to a describer again; what was said about it then still stands.'

/**
 * What stands in, on a `pictureConsent` persona's turn, for a picture on this
 * message that the gate did not describe (the model reads pictures) and the
 * transport budget cannot send (#679). No describer was named for it, so it
 * is omitted with this note rather than described.
 */
export const CURRENT_PICTURE_OVER_BUDGET_NOTE = 'This picture was omitted: it is over the request budget, and no describer was named for it.'

/**
 * The gate's descriptions of this turn's pictures, plus a note for every
 * other picture, so the transport budget never puts a picture to a describer
 * the user was not shown: an earlier message's pictures get
 * `EARLIER_PICTURE_NOTE`, and this message's pictures the gate left alone
 * get `CURRENT_PICTURE_OVER_BUDGET_NOTE`. A picture within budget is sent as
 * bytes and never looks its note up.
 */
function withUnconsentedPictureNotes(
  described: ReadonlyMap<string, FallbackResult> | undefined,
  payloads: ReadonlyMap<string, { attachments: unknown[] }>,
  currentMessageId: string,
): Map<string, FallbackResult> {
  const out = new Map<string, FallbackResult>(described ?? [])
  let earlier = 0
  let current = 0
  for (const [messageId, payload] of payloads) {
    const isCurrent = messageId === currentMessageId
    for (const attachment of payload.attachments) {
      const a = attachment as { id?: unknown; filename?: unknown; mimeType?: unknown }
      if (typeof a.id !== 'string' || typeof a.mimeType !== 'string' || !a.mimeType.startsWith('image/') || out.has(a.id)) continue
      out.set(a.id, {
        type: 'unsupported',
        error: isCurrent ? CURRENT_PICTURE_OVER_BUDGET_NOTE : EARLIER_PICTURE_NOTE,
        processingMetadata: { originalFilename: typeof a.filename === 'string' ? a.filename : 'picture', originalMimeType: a.mimeType },
      })
      if (isCurrent) current++
      else earlier++
    }
  }
  logger.debug('Console turn noted pictures no describer was named for', {
    describedByGate: described?.size ?? 0,
    earlierNoted: earlier,
    currentNoted: current,
  })
  return out
}

/**
 * Fire async background tasks after a console turn. Context-summary check
 * (for auto-titling the past-chats list) only. Memory extraction is
 * deliberately omitted — a console forms no persistent memories.
 */
async function triggerAsyncTasks(
  repos: ConsoleRepos,
  chatId: string,
  userId: string,
  connectionProfile: ConnectionProfile
): Promise<void> {
  try {
    const chatSettings = await getInstanceSettings()
    if (!chatSettings?.cheapLLMSettings) return

    triggerContextSummaryCheck(repos, {
      chatId,
      userId,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      connectionProfile,
      chatSettings: { cheapLLMSettings: chatSettings.cheapLLMSettings },
    }).catch(error => {
      logger.warn('Failed to trigger context summary check', {
        chatId,
        error: getErrorMessage(error),
      })
    })
  } catch (error) {
    logger.warn('Failed to trigger async tasks', {
      chatId,
      error: getErrorMessage(error),
    })
  }
}
