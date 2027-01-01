/**
 * Help Chat Orchestrator Service
 *
 * Simplified orchestrator for help chat message handling.
 * Reuses streaming, tool execution, and memory services from the
 * main chat system but skips Salon-specific complexity:
 * no turn manager, whispers, Concierge, scene state, story backgrounds,
 * RNG, or compression.
 */

import { fitHistoryToWindow } from '@/lib/services/chat-message/turn-fit'
import { learnContextWindow } from '@/lib/llm/model-context-data'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { describeProfileApiKeyFailure, resolveConnectionProfileApiKey } from '@/lib/services/api-key.service'
import { stripCharacterNamePrefix } from '@/lib/llm/message-formatter'
import type { getRepositories } from '@/lib/repositories/factory'
import type { MessageEvent, ChatMetadataBase } from '@/lib/schemas/types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type { HelpChatSendOptions } from './types'
import {
  buildTools,
  streamMessage,
  encodeContentChunk,
  encodeDoneEvent,
  encodeErrorEvent,
  encodeTurnStartEvent,
  encodeTurnCompleteEvent,
  encodeChainCompleteEvent,
  safeEnqueue,
  safeClose,
} from '@/lib/services/chat-message/streaming.service'
import {
  processToolCalls,
  saveToolMessages,
  createToolContext,
} from '@/lib/services/chat-message/tool-execution.service'
import { allArgumentsUnreadable, createCutOffRetryRule, cutOffToolResults, keptOfStoppedTextBlockReply, readRequestedTextBlockCalls, readRequestedToolCalls, stopLeftCallsUnrun, type RequestedToolCall, type ToolCallCutOff } from '@/lib/services/chat-message/requested-tool-calls'
import {
  buildAssistantTextMessages,
  buildAssistantToolCallMessages,
  buildToolResultMessages,
  type ThreadedMessage,
} from '@/lib/services/chat-message/tool-call-threading'
import {
  buildNativeToolSystemInstructions,
  checkShouldUseTextBlockTools,
  buildTextBlockSystemInstructions,
  determineTextBlockToolOptions,
} from '@/lib/services/chat-message/pseudo-tool.service'
import { submittedAnswer } from '@/lib/services/agent-loop/submit-final-response'
import {
  buildAgentModeInstructions,
  buildForceFinalMessage,
  extractSubmitFinalResponseFromText,
} from '@/lib/services/chat-message/agent-mode-resolver.service'
import {
  triggerTurnMemoryExtraction,
  triggerContextSummaryCheck,
} from '@/lib/services/chat-message/memory-trigger.service'
import { buildHelpChatSystemPrompt } from '@/lib/help-chat/system-prompt-builder'
import { resolveAllHelpContentForUrl } from '@/lib/help-chat/context-resolver'
import { profileParams } from '@/lib/llm/cheap-llm'
import { endedWithoutFinishReason, extractFinishReason, isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { getInstanceSettings } from '@/lib/instance-settings'
import { getErrorMessage } from '@/lib/error-utils'
import { whileWritingLines } from '@/lib/process/closed-file-text'
import { currentTurnStopSignal, isCurrentTurnStopped, runWithTurnControl } from '@/lib/chat/turn-control'
import { isCurrentRunStopped, runDetached, RunStoppedError } from '@/lib/process/stoppable-runs'
import { loadSpeakerNames, nameInForce } from '@/lib/chat/speaker-names'
import { replayStoredHistory } from '@/lib/services/console-engine/replayed-history'
import { readOr } from '@/lib/database/repositories/read-or'
import { NO_HELP_PROFILE_MESSAGE, resolveHelpParticipantProfile } from './help-profile'

const logger = createServiceLogger('HelpChatOrchestrator')

/** Shown when a help character's whole turn wrote nothing. */
const NO_REPLY_MESSAGE =
  'Your help character opened its mouth, thought better of it, and said nothing whatever. Do put the question again.'

/** The same, when the reply that ended the turn had reached its output limit. */
const NO_REPLY_CUT_OFF_MESSAGE =
  'Your help character reached its output limit before a word of the answer was on the page. Raise Max Tokens on its connection profile, then put the question again.'

/** The same, when an earlier reply of the turn did write something, which is saved and on show. */
const REST_CUT_OFF_MESSAGE =
  'Your help character reached its output limit before it could finish; what it had already written is safe in the conversation. Should you want the rest, raise Max Tokens on its connection profile and ask again.'

/** The same, when the last reply ended with no reason given, as one does whose connection was closed partway. */
const REST_UNEXPLAINED_MESSAGE =
  'The line went dead before your help character could finish; what it had already written is safe in the conversation. Should you want the rest, do ask again.'

/**
 * Handle sending a message in a help chat and streaming the response.
 * All selected help characters respond sequentially.
 */
export async function handleHelpChatMessage(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  options: HelpChatSendOptions
): Promise<ReadableStream<Uint8Array>> {
  // Frames (`lib/chat/stream-frames.ts`) through the Salon's encoders.
  const encoder = new TextEncoder()

  return new ReadableStream({
    async start(controller) {
      const turn = async (): Promise<void> => {
        // Get chat metadata
        const chat = await repos.chats.findById(chatId)
        if (!chat) throw new Error('Chat not found')
        if (chat.chatType !== 'help') throw new Error('Not a help chat')


        // Save user message
        const userMessage: MessageEvent = {
          type: 'message',
          id: crypto.randomUUID(),
          role: 'USER',
          content: options.content,
          attachments: [],
          createdAt: new Date().toISOString(),
        }
        await repos.chats.addMessage(chatId, userMessage)

        // Get active LLM-controlled participants sorted by displayOrder
        const activeParticipants = chat.participants
          .filter(p => isParticipantPresent(p.status) && p.controlledBy === 'llm')
          .sort((a, b) => a.displayOrder - b.displayOrder)

        if (activeParticipants.length === 0) {
          throw new Error('No active help characters in chat')
        }

        const isMultiCharacter = activeParticipants.length > 1

        // Resolve page context from help files
        const pageUrl = chat.helpPageUrl || '/'
        const allPageContexts = await resolveAllHelpContentForUrl(pageUrl)
        const primaryContext = allPageContexts[0] || null
        const additionalContexts = allPageContexts.slice(1)


        // Process each participant sequentially
        for (let i = 0; i < activeParticipants.length && !isCurrentTurnStopped(); i++) {
          const participant = activeParticipants[i]

          try {
            if (isMultiCharacter && i > 0) {
              // Send turn start event for subsequent characters
              const name = nameInForce(await loadSpeakerNames(chat), participant.id)
              safeEnqueue(controller, encodeTurnStartEvent(encoder, {
                participantId: participant.id,
                characterName: name || 'Unknown',
                chainDepth: i,
              }))
            }

            const messageId = await processHelpResponse(
              repos, chatId, userId, chat, participant,
              primaryContext, additionalContexts,
              activeParticipants, controller, encoder
            )

            if (isMultiCharacter && i > 0) {
              safeEnqueue(controller, encodeTurnCompleteEvent(encoder, {
                participantId: participant.id,
                messageId: messageId || '',
                chainDepth: i,
              }))
            }
          } catch (error) {
            logger.error('Error processing help response for participant', {
              chatId,
              participantId: participant.id,
              error: getErrorMessage(error),
            })
            safeEnqueue(controller, encodeErrorEvent(
              encoder,
              getErrorMessage(error, 'Failed to generate response'),
              'processing_error',
              ''
            ))
          }
        }

        if (isMultiCharacter) {
          safeEnqueue(controller, encodeChainCompleteEvent(encoder, {
            reason: isCurrentTurnStopped() ? 'stopped' : 'cycle_complete',
            nextSpeakerId: null,
            chainDepth: activeParticipants.length - 1,
          }))
        }

        // Trigger async background tasks
        if (!isCurrentTurnStopped()) {
          runDetached('help-chat-after-turn', () => triggerAsyncTasks(repos, chatId, userId, chat, activeParticipants[0]))
        }

        safeClose(controller)
      }

      try {
        // A run the operator or the lock can stop: what streamed is kept as the reply.
        // The answers to one question are one scope, for the mark of a line that drew on
        // a file closed to embedding: each helper reads what the one before it said.
        await runWithTurnControl(chatId, () => whileWritingLines(turn), { label: 'help-chat', close: () => safeClose(controller) })
      } catch (error) {
        logger.error('Help chat message error', {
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
      logger.debug('Help chat client went away; the reply goes on without it', { chatId })
    },
  })
}

/**
 * Process a single help character's response, including agent-mode tool loops.
 */
async function processHelpResponse(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  chat: ChatMetadataBase,
  participant: ChatMetadataBase['participants'][number],
  primaryContext: Awaited<ReturnType<typeof resolveAllHelpContentForUrl>>[number] | null,
  additionalContexts: Awaited<ReturnType<typeof resolveAllHelpContentForUrl>>,
  allParticipants: ChatMetadataBase['participants'],
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder
): Promise<string | null> {
  // Load character data
  const character = await repos.characters.findById(participant.characterId)
  if (!character) throw new Error('Character not found')


  // Load connection profile: the participant's own, else the character's
  // pick now (help-profile.ts — the same answer eligibility gave).
  const profileResolution = await resolveHelpParticipantProfile(repos, participant, character)
  if (!profileResolution.ok) {
    throw new Error(
      profileResolution.reason === 'no-tool-capable-profile'
        ? NO_HELP_PROFILE_MESSAGE
        : 'Connection profile not found'
    )
  }
  const connectionProfile = profileResolution.profile

  // Get API key — required for a hosted provider, optional but still forwarded
  // for one that merely accepts a key (Bug 81)
  const keyResolution = await resolveConnectionProfileApiKey(repos, connectionProfile)
  if (!keyResolution.ok) {
    throw new Error(describeProfileApiKeyFailure(keyResolution.reason))
  }
  const apiKey = keyResolution.apiKey

  // Get user character identity (from user profile)
  const userSettings = await readOr(null, () => repos.users.findById(userId), 'the reply is written without the name of the operator')
  const userCharacter = userSettings ? { name: userSettings.name || 'User', description: '' } : null

  // Get other character names for multi-character context
  // (by the names of the seats, which need no vault)
  const seatNames = chat.participants.length > 1 ? await loadSpeakerNames(chat) : undefined
  const otherCharacterNames = allParticipants
    .filter(p => p.id !== participant.id)
    .map(p => seatNames && nameInForce(seatNames, p.id))
    .filter((name): name is string => !!name)

  // Build tools — agent mode always enabled for help chats, help tools always enabled
  const { tools, modelSupportsNativeTools, offer: toolOffer } = await buildTools({
    connectionProfile,
    userId,
    agentModeEnabled: true,
    isMultiCharacter: allParticipants.length > 1,
    helpToolsEnabled: true,
  })


  // Determine tool mode (native vs pseudo-tool). Help-chat does not yet
  // implement the simple-json continuation loop, so anything that would
  // resolve to simple-json is downgraded to text-block here.
  const profilePseudoToolMode = (connectionProfile as { pseudoToolMode?: 'auto' | 'native' | 'simple-json' | 'text-block' }).pseudoToolMode
  const effectivePseudoToolMode: 'auto' | 'native' | 'text-block' =
    profilePseudoToolMode === 'simple-json' ? 'text-block' : (profilePseudoToolMode ?? 'auto')
  const useTextBlockTools = checkShouldUseTextBlockTools(modelSupportsNativeTools, effectivePseudoToolMode)

  // Build tool instructions
  let toolInstructions = ''
  if (useTextBlockTools) {
    const textBlockOptions = determineTextBlockToolOptions(
      null, // imageProfileId
      false, // allowWebSearch
      allParticipants.length > 1, // isMultiCharacter
      false, // hasProject
      true, // helpToolsEnabled
      false, // canDressThemselves - not applicable for help chats
      false, // canCreateOutfits - not applicable for help chats
      false,  // canManageInventory — no inventory_* tools here
    )
    toolInstructions = buildTextBlockSystemInstructions(textBlockOptions)
  } else if (tools.length > 0) {
    toolInstructions = buildNativeToolSystemInstructions('assistant')
  }

  // Build agent mode instructions (always enabled for help chats)
  const maxAgentTurns = 10
  const agentInstructions = buildAgentModeInstructions(maxAgentTurns, 'research')
  toolInstructions = toolInstructions
    ? `${toolInstructions}\n\n${agentInstructions}`
    : agentInstructions

  // Build help-specific system prompt
  const systemPrompt = buildHelpChatSystemPrompt({
    character,
    userCharacter,
    pageContext: primaryContext,
    additionalPageContexts: additionalContexts,
    otherCharacterNames: otherCharacterNames.length > 0 ? otherCharacterNames : undefined,
    toolInstructions,
  })

  // The whole transcript, uncompressed, replayed as the consoles replay theirs:
  // an earlier turn's tool results as text, and no message without words.
  // With several characters in the chat, from this one's seat.
  const messages = await repos.chats.getMessages(chatId)
  const seat = seatNames ? { participantId: participant.id, names: seatNames } : undefined

  let conversationMessages: ThreadedMessage[] = [
    { role: 'system', content: systemPrompt },
    ...replayStoredHistory(messages, connectionProfile, seat).map(({ role, content }) => ({ role, content })),
  ]

  // Effective tools: native tools only when supported and not in text-block mode
  const effectiveTools = (!useTextBlockTools && modelSupportsNativeTools) ? tools : []

  // The help chat sends its whole transcript, uncompressed. When that has
  // outgrown the model's window the oldest turns are left out of the request
  // (#771); the stored conversation is untouched.
  await learnContextWindow(connectionProfile.provider, connectionProfile.modelName, connectionProfile, currentTurnStopSignal())
  const fittedHistory = fitHistoryToWindow({
    messages: conversationMessages,
    toolSchemaTokens: effectiveTools.length > 0 ? countToolSchemaTokens(effectiveTools, connectionProfile.provider) : 0,
    profile: connectionProfile,
  })
  if (fittedHistory.droppedMessages > 0) {
    logger.info('Help chat left its oldest messages out to fit the model context window', {
      chatId,
      model: connectionProfile.modelName,
      droppedMessages: fittedHistory.droppedMessages,
      sentMessages: fittedHistory.messages.length,
      estimatedInputTokens: fittedHistory.fit.estimatedInputTokens,
      safeInputLimit: fittedHistory.fit.safeInputLimit,
    })
    conversationMessages = fittedHistory.messages
  } else {
    logger.debug('Help chat transcript fits the model context window whole', {
      chatId,
      estimatedInputTokens: fittedHistory.fit.estimatedInputTokens,
      safeInputLimit: fittedHistory.fit.safeInputLimit,
    })
  }

  // Agent mode loop
  let agentTurnCount = 0
  const mayAskAgain = createCutOffRetryRule()
  let fullResponse = ''
  let finalMessageId: string | null = null
  const totalUsage = { promptTokens: 0, completionTokens: 0 }
  const toolCallHistory: string[] = [] // Track tool call signatures for loop detection
  const MAX_DUPLICATE_TOOL_CALLS = 2 // Force response after this many identical calls
  // The most recent tool result this turn produced, kept for the stuck-loop
  // nudge. Tracked here rather than searched for by role, because a result
  // without a provider call id is threaded as `[Tool Result: …]` user text
  // (see buildToolResultMessages) and would not be found under role 'tool'.
  let lastToolResultContent: string | null = null

  // Whether the latest reply reached its output limit, or gave no finish reason
  // when its provider always does: to say why when the turn ends with nothing
  // written, and to say that a written reply may be missing its ending (#1107).
  let lastReplyCutOff = false
  let lastReplyUnexplained = false

  // The latest reply of this turn that wrote prose beside its tool calls, saved
  // as its own message. A model may answer in full there, offer a page with
  // help_navigate, and have nothing to add afterwards.
  let earlierProseMessageId: string | null = null

  // Set when a stop cuts the reply short: what streamed is the reply, as with
  // a stopped Salon turn, and no tool it had begun to ask for runs.
  let stopped = false

  // Whether calls sent beside the final answer were run.
  let ranCallsBesideAnswer = false

  const runTools = (toolCalls: RequestedToolCall[]) => {
    const toolContext = createToolContext(
      chatId,
      userId,
      character.id,
      participant.id,
      null, // imageProfileId
      undefined, // embeddingProfileId
      null, // projectId
    )
    toolContext.toolOffer = toolOffer
    // Per-tool status updates are emitted inside processToolCalls
    return processToolCalls(
      toolCalls,
      toolContext,
      controller,
      encoder,
      { characterName: character.name, characterId: character.id },
    )
  }

  while (agentTurnCount <= maxAgentTurns) {
    if (isCurrentTurnStopped()) break
    agentTurnCount++


    // Force final response if at turn limit
    if (agentTurnCount === maxAgentTurns) {
      const forceMessage = buildForceFinalMessage('research')
      conversationMessages.push({ role: 'user', content: forceMessage })
    }

    // Stream the response
    let currentResponse = ''
    let streamUsage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null = null
    let rawResponse: unknown = null
    // This response's own thinking blocks (Anthropic, #548), handed back on
    // the assistant tool-call turn below and kept nowhere else.
    let turnThinkingBlocks: unknown[] | undefined
    // This response's reasoning (cumulative per call; last wins) and thought
    // signature, handed back on the tool-call turn for providers that require
    // them (DeepSeek's reasoning_content, Google's thought signature) (#654).
    // Request-local continuation state, reset per call; never shown or stored.
    let turnReasoning = ''
    let turnThoughtSignature: string | undefined

    try {
      for await (const chunk of streamMessage({
        messages: conversationMessages,
        connectionProfile,
        apiKey,
        // The profile's own parameters (prompt-cache breakpoints, thinking,
        // max tokens) — an empty object here left every Anthropic call in this
        // loop uncached.
        modelParams: profileParams(connectionProfile) ?? {},
        tools: effectiveTools,
        useNativeWebSearch: false,
        userId,
        chatId,
        characterId: character.id,
      })) {
        if (chunk.content) {
          currentResponse += chunk.content
          safeEnqueue(controller, encodeContentChunk(encoder, chunk.content))
        }
        if (chunk.usage) streamUsage = chunk.usage
        if (chunk.rawResponse) rawResponse = chunk.rawResponse
        if (chunk.thinkingBlocks) turnThinkingBlocks = chunk.thinkingBlocks
        if (chunk.reasoningContent && chunk.reasoningContent !== turnReasoning) {
          turnReasoning = chunk.reasoningContent
        }
        if (chunk.thoughtSignature) turnThoughtSignature = chunk.thoughtSignature
      }
    } catch (error) {
      if (!(error instanceof RunStoppedError)) throw error
      stopped = true
    }
    // A stopped stream ends quietly, like a finished one.
    if (isCurrentTurnStopped()) stopped = true

    if (stopped) {
      fullResponse = useTextBlockTools
        ? keptOfStoppedTextBlockReply(currentResponse)
        : currentResponse
      logger.info('Help chat reply stopped; keeping what streamed', {
        chatId,
        by: isCurrentRunStopped() ? 'lock' : 'operator',
        participantId: participant.id,
        chars: fullResponse.length,
      })
      break
    }

    totalUsage.promptTokens += streamUsage?.promptTokens || 0
    totalUsage.completionTokens += streamUsage?.completionTokens || 0

    // Check for tool calls
    let hasToolCalls = false
    let toolCallsToProcess: RequestedToolCall[] | null = null
    // Set to the cause when calls came in a reply that was cut off and a
    // turn is left to ask again (after a filter, once): none of them runs, and a submit_final_response
    // among them is not taken as the answer (#1083). On the last turn nothing
    // runs either way.
    let retryCutOffCalls: ToolCallCutOff | null = null
    lastReplyCutOff = isTruncatedFinishReason(extractFinishReason(rawResponse))
    lastReplyUnexplained = endedWithoutFinishReason(rawResponse, connectionProfile.provider)

    let requested: { toolCalls: RequestedToolCall[]; cutOff: ToolCallCutOff | null } | null = null
    if (modelSupportsNativeTools && !useTextBlockTools) {
      requested = readRequestedToolCalls(rawResponse, connectionProfile.provider)
    } else if (useTextBlockTools) {
      const textCalls = readRequestedTextBlockCalls(rawResponse, connectionProfile.provider, currentResponse)
      currentResponse = textCalls.prose
      requested = textCalls
    }
    if (requested && requested.toolCalls.length > 0) {
      toolCallsToProcess = requested.toolCalls
      hasToolCalls = true
      const mayRetry = mayAskAgain(requested.cutOff)
      if (requested.cutOff) {
        retryCutOffCalls = mayRetry && agentTurnCount < maxAgentTurns ? requested.cutOff : null
        logger.warn('Help chat tool call(s) cut off; not running them', {
          cutOff: requested.cutOff,
          chatId,
          characterName: character.name,
          turn: agentTurnCount,
          toolNames: requested.toolCalls.map(tc => tc.name),
          willRetry: retryCutOffCalls !== null,
        })
      }
    }

    // Check for submit_final_response (agent mode completion). One whose
    // arguments cannot be read is refused with a turn left, like a cut-off one;
    // on the last turn the prose stands.
    let isSubmitFinal = !retryCutOffCalls && (toolCallsToProcess?.some((tc) =>
      tc.name === 'submit_final_response' && (!tc.argumentsUnreadable || agentTurnCount >= maxAgentTurns)
    ) ?? false)

    if (isSubmitFinal && toolCallsToProcess) {
      // Extract the final response content from the tool call
      const submitCall = toolCallsToProcess.find((tc) =>
        tc.name === 'submit_final_response'
      )
      const finalContent = submittedAnswer(submitCall, currentResponse)

      // The calls sent beside it run first, and are saved, because the answer
      // may say what they did ("I have opened the page"). No reply follows, so
      // their results are not threaded back. None runs from a cut-off reply.
      const callsBeside = toolCallsToProcess.filter((tc) => tc.name !== 'submit_final_response')
      if (callsBeside.length > 0 && !requested?.cutOff) {
        logger.debug('Help chat running tool calls sent beside the final answer', {
          chatId,
          characterName: character.name,
          turn: agentTurnCount,
          toolNames: callsBeside.map((tc) => tc.name),
        })
        try {
          const beside = await runTools(callsBeside)
          ranCallsBesideAnswer = true
          stopped = stopLeftCallsUnrun(beside.toolMessages)
          await saveToolMessages(repos, chatId, beside.toolMessages, beside.generatedImagePaths, character.id)
        } catch (error) {
          // A tool that fails comes back as a result; this is the run or the
          // save itself. The answer is whole and is not lost with it.
          logger.error('Help chat could not run or save the tool calls sent beside the final answer', {
            chatId,
            participantId: participant.id,
            toolNames: callsBeside.map((tc) => tc.name),
            error: getErrorMessage(error),
          })
        }
      }

      // The answer may say that the calls were made. As with any stopped
      // reply, what streamed is kept.
      if (stopped) {
        logger.info('Help chat final answer not given: stopped before the calls beside it had run', {
          chatId,
          participantId: participant.id,
          chars: currentResponse.length,
        })
        fullResponse = currentResponse
        break
      }

      if (finalContent && finalContent !== currentResponse) {
        // The LLM put the response in the tool call, send it as content
        safeEnqueue(controller, encodeContentChunk(encoder, finalContent))
        currentResponse = finalContent
      }
      fullResponse = currentResponse
      hasToolCalls = false // Don't process submit_final_response as a tool

    }

    // Fallback: some models output submit_final_response as JSON text instead
    // of a proper tool call (e.g., {"response":"actual content here"})
    if (!isSubmitFinal && !hasToolCalls) {
      const extracted = extractSubmitFinalResponseFromText(currentResponse)
      if (extracted !== currentResponse) {
        isSubmitFinal = true
        currentResponse = extracted
        fullResponse = extracted
        hasToolCalls = false
      }
    }

    // Nothing of a cut-off reply runs; one that gets no retry ends the turn with its prose.
    const cutOffForGood = !!requested?.cutOff && !retryCutOffCalls
    if (hasToolCalls && !isSubmitFinal && !cutOffForGood && toolCallsToProcess && agentTurnCount < maxAgentTurns) {
      // Detect repeated identical tool calls (stuck agent loop). Cut-off and
      // unreadable calls are left out: they all carry empty arguments, so they
      // would read as repeats of calls that were answered. The turn limit bounds them.
      const nothingRuns = retryCutOffCalls !== null || allArgumentsUnreadable(toolCallsToProcess)
      const callSignature = JSON.stringify(toolCallsToProcess.map(tc => ({ name: tc.name, arguments: tc.arguments })))
      const duplicateCount = nothingRuns ? 0 : toolCallHistory.filter(sig => sig === callSignature).length
      if (!nothingRuns) toolCallHistory.push(callSignature)

      if (duplicateCount >= MAX_DUPLICATE_TOOL_CALLS) {
        logger.warn('Agent stuck in tool call loop, forcing final response', {
          chatId,
          characterName: character.name,
          turn: agentTurnCount,
          duplicateCount: duplicateCount + 1,
          toolNames: toolCallsToProcess.map(tc => tc.name),
        })

        // Echo the most recent tool result back to the model
        const toolDataReminder = lastToolResultContent
          ? `\n\nHere is the data you already received from your previous tool call:\n${lastToolResultContent}`
          : ''

        // Nudge the model: inject a message telling it to use the data it already has
        conversationMessages.push(...buildAssistantTextMessages(currentResponse))
        conversationMessages.push({
          role: 'user',
          content: `You have already called the same tool with the same arguments ${duplicateCount + 1} times and received the same result each time. You already have all the data you need — do NOT call any more tools. Please call the submit_final_response tool NOW with your answer based on the data you already received. Read the tool results carefully and include the actual data in your response.${toolDataReminder}`,
        })
        continue
      }

      // Save assistant message with tool calls
      const assistantMessage: MessageEvent = {
        type: 'message',
        id: crypto.randomUUID(),
        role: 'ASSISTANT',
        content: currentResponse,
        participantId: participant.id,
        provider: connectionProfile.provider,
        modelName: connectionProfile.modelName,
        promptTokens: streamUsage?.promptTokens,
        completionTokens: streamUsage?.completionTokens,
        tokenCount: (streamUsage?.promptTokens || 0) + (streamUsage?.completionTokens || 0),
        attachments: [],
        createdAt: new Date().toISOString(),
      }
      await repos.chats.addMessage(chatId, assistantMessage)
      if (currentResponse.trim()) earlierProseMessageId = assistantMessage.id

      // Bug 124: the assistant turn must carry the `toolCalls` it made and
      // each result must be paired back by `toolCallId`, exactly as the
      // Salon's native loop does. Every plugin but Google drops an id-less
      // `tool` row, so without the pairing the model never saw its own
      // results, searched again, and the duplicate guard forced an empty
      // final. The shared helpers frame id-less results (pseudo-tool path)
      // as `[Tool Result: …]` user text instead.
      logger.debug('Help chat threading tool-call turn', {
        chatId,
        turn: agentTurnCount,
        hasReasoning: !!turnReasoning,
        hasThoughtSignature: !!turnThoughtSignature,
        hasThinkingBlocks: !!turnThinkingBlocks?.length,
      })
      conversationMessages.push(
        ...buildAssistantToolCallMessages(toolCallsToProcess, currentResponse, {
          reasoningContent: turnReasoning || undefined,
          thoughtSignature: turnThoughtSignature,
          thinkingBlocks: turnThinkingBlocks,
        }),
      )

      // Execute tools
      const toolResult = retryCutOffCalls
        ? cutOffToolResults(toolCallsToProcess, retryCutOffCalls)
        : await runTools(toolCallsToProcess)

      // Save tool messages
      if (toolResult.toolMessages.length > 0) {
        await saveToolMessages(
          repos,
          chatId,
          toolResult.toolMessages,
          toolResult.generatedImagePaths,
          character.id,
        )

        // Add tool results to conversation for next iteration, paired to the
        // call that produced them
        const threadedResults = toolResult.toolMessages.map((tm) => ({
          ...tm,
          content: JSON.stringify({ tool: tm.toolName, success: tm.success, result: tm.content }),
        }))
        const resultMessages = buildToolResultMessages(threadedResults)
        conversationMessages.push(...resultMessages)
        // A notice that nothing ran is not data the stuck-loop nudge may offer back.
        if (!nothingRuns) {
          lastToolResultContent = resultMessages[resultMessages.length - 1]?.content ?? null
        }

        logger.debug('Threaded help-chat tool results into the conversation', {
          chatId,
          characterName: character.name,
          turn: agentTurnCount,
          toolNames: toolResult.toolMessages.map((tm) => tm.toolName),
          pairedByCallId: toolResult.toolMessages.filter((tm) => tm.callId).length,
          framedAsText: toolResult.toolMessages.filter((tm) => !tm.callId).length,
        })
      }


      // Continue agent loop
      continue
    }

    // No tool calls or final response — done
    fullResponse = currentResponse
    break
  }

  // Nothing had streamed. A lock says why; the operator knows.
  if (isCurrentTurnStopped() && !fullResponse.trim()) {
    if (isCurrentRunStopped()) throw new RunStoppedError()
    return null
  }

  // Clean up response — strip character name prefix if present
  fullResponse = stripCharacterNamePrefix(fullResponse, character.name)

  // Handle models that output submit_final_response as JSON text instead of
  // a proper tool call (e.g., {"response":"actual content here"})
  fullResponse = extractSubmitFinalResponseFromText(fullResponse)

  // Tokens and cost were accounted per call in logLLMCall
  // (usage-accounting.service.ts).
  const sendDone = (messageId: string, endedWithoutReason = false) => safeEnqueue(controller, encodeDoneEvent(encoder, {
    messageId,
    participantId: participant.id,
    usage: totalUsage,
    cacheUsage: null,
    attachmentResults: null,
    toolsExecuted: agentTurnCount > 1 || ranCallsBesideAnswer,
    endedWithoutReason: endedWithoutReason || undefined,
  }))

  if (!fullResponse.trim()) {
    // The answer came earlier in the turn and is saved: an ordinary ending.
    if (earlierProseMessageId && !lastReplyCutOff && !lastReplyUnexplained) {
      logger.debug('Help chat turn ended on a blank reply; its earlier prose stands as the answer', {
        chatId,
        participantId: participant.id,
        turns: agentTurnCount,
        messageId: earlierProseMessageId,
      })
      sendDone(earlierProseMessageId)
      return earlierProseMessageId
    }

    // Nothing written, or the rest was cut off: say so. The caller turns the
    // throw into an error frame, which the Ask tab shows; ending quietly would
    // look like a hang.
    logger.warn('Help chat turn ended with no text in its last reply', {
      chatId,
      participantId: participant.id,
      turns: agentTurnCount,
      cutOff: lastReplyCutOff,
      noFinishReason: lastReplyUnexplained,
      earlierProse: earlierProseMessageId !== null,
    })
    if (earlierProseMessageId) throw new Error(lastReplyCutOff ? REST_CUT_OFF_MESSAGE : REST_UNEXPLAINED_MESSAGE)
    throw new Error(lastReplyCutOff ? NO_REPLY_CUT_OFF_MESSAGE : NO_REPLY_MESSAGE)
  }

  // Save final assistant message
  if (fullResponse) {
    const assistantMessage: MessageEvent = {
      type: 'message',
      id: crypto.randomUUID(),
      role: 'ASSISTANT',
      content: fullResponse,
      participantId: participant.id,
      provider: connectionProfile.provider,
      modelName: connectionProfile.modelName,
      promptTokens: totalUsage.promptTokens,
      completionTokens: totalUsage.completionTokens,
      tokenCount: totalUsage.promptTokens + totalUsage.completionTokens,
      attachments: [],
      createdAt: new Date().toISOString(),
    }
    await repos.chats.addMessage(chatId, assistantMessage)
    finalMessageId = assistantMessage.id
    // A stopped reply was cut off by the operator, who knows it; the flag would
    // then be left over from an earlier reply of this turn.
    const endedWithoutReason = !stopped && lastReplyUnexplained
    logger.debug('Help chat saved the final reply', {
      chatId,
      participantId: participant.id,
      chars: fullResponse.length,
      stopped,
      endedWithoutReason,
    })
    sendDone(assistantMessage.id, endedWithoutReason)
  }

  return finalMessageId
}

/**
 * Trigger async background tasks after help chat message processing.
 * Fires context summary check (re-titling) and memory extraction.
 */
async function triggerAsyncTasks(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  userId: string,
  _chat: ChatMetadataBase,
  firstParticipant: ChatMetadataBase['participants'][number]
): Promise<void> {
  try {
    const chatSettings = await getInstanceSettings()
    if (!chatSettings?.cheapLLMSettings) {
      return
    }

    const firstCharacter = await repos.characters.findById(firstParticipant.characterId)
    if (!firstCharacter) {
      return
    }
    const profileResolution = await resolveHelpParticipantProfile(repos, firstParticipant, firstCharacter)
    if (!profileResolution.ok) {
      logger.debug('Help chat async tasks skipped: no profile for the first participant', {
        chatId,
        participantId: firstParticipant.id,
        reason: profileResolution.reason,
      })
      return
    }
    const connectionProfile = profileResolution.profile

    // Trigger context summary check (for auto re-titling)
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

    // Per-turn memory extraction. The trigger reads chat state itself to
    // resolve the turn opener, so we don't need to plumb the most recent
    // user/assistant messages through here.
    triggerTurnMemoryExtraction(repos, {
      chatId,
      userId,
      connectionProfile,
      chatSettings: { cheapLLMSettings: chatSettings.cheapLLMSettings },
    }).catch(error => {
      logger.warn('Failed to trigger memory extraction', {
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
