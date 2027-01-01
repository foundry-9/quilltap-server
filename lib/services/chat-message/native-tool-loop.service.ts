/**
 * Native Tool Loop Service
 *
 * Owns the orchestrator's bounded "stream → execute native tool calls →
 * re-stream" loop that runs after the primary stream completes. Behavior:
 *
 *   1. Each iteration inspects `currentRawResponse` for provider-native tool
 *      calls (function-calling tool-use blocks, etc.). Zero calls → exit. In
 *      a reply cut off at the output limit, or one that ended mid-call with no
 *      finish reason (#1091), a half-written call counts too: no call from
 *      such a reply is run, and the model is told to try again: once only
 *      after a reply that the provider's filter ended (`createCutOffRetryRule`).
 *   2. In research-flavoured agent mode (an assistant character), the only
 *      flavour offered it, `submit_final_response` is special: it terminates the
 *      loop and stamps `streaming.fullResponse` with the model's structured
 *      final answer. The **ghost-wrap guardrail** rejects an iteration-0,
 *      sole-tool-call `submit_final_response` with no prose — almost always
 *      a re-wrap of a previously-concluded turn rather than a response to
 *      the current user message — and synthesizes a failure tool result so
 *      the loop re-prompts for a conversational reply.
 *   3. Per iteration: dispatch via `processToolCalls`, append the assistant
 *      turn (with `toolCalls:` for callId-bearing providers, or empty content
 *      when the model emitted only tool calls), append one message per tool
 *      result (native `tool` role when a callId is available, text fallback
 *      otherwise), re-stream with the same tool slate, accumulate into
 *      `streaming.fullResponse`.
 *   4. After the loop, if iterations hit `effectiveMaxTurns` without
 *      `submit_final_response` succeeding, and the last reply is not already
 *      a finished turn (prose that asks for no tool), agent mode runs a
 *      single force-final pass. For research it may overwrite
 *      `streaming.fullResponse` from a submit_final_response in the
 *      force-final response; for in-character (a roleplay character) it
 *      asks for the turn in prose with no further tools. Non-agent mode
 *      just logs the cap.
 *
 * Mutations: `streaming.fullResponse`, `streaming.usage`, `streaming.cacheUsage`,
 * `streaming.attachmentResults`, `streaming.rawResponse`, `streaming.thoughtSignature`,
 * `streaming.reasoningContent` are all written in place (the two usage counts
 * are added to, through `addCallUsage`). `toolMessages` and
 * `generatedImagePaths` are appended via `.push(...)` so the orchestrator's
 * bindings stay live.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import {
  encodeContentChunk,
  encodeStatusEvent,
  safeEnqueue,
  streamMessage,
  applyReasoningChunk,
  flushReasoningSegment,
  nextTurnSeq,
  type StreamOptions,
} from './streaming.service'
import { detectToolCallsInResponse, processToolCalls } from './tool-execution.service'
import { buildAssistantTextMessages, buildAssistantToolCallMessages, buildToolResultMessages } from './tool-call-threading'
import { buildForceFinalMessage, generateIterationSummary, type ResolvedAgentMode } from './agent-mode-resolver.service'
import { allArgumentsUnreadable, callsCanBeActedOn, createCutOffRetryRule, cutOffToolResults, readRequestedToolCalls, repeatedOpeningLength, stopLeftCallsUnrun } from './requested-tool-calls'
import { submitFinalResponseText } from '@/lib/services/agent-loop/submit-final-response'
import { addCallUsage } from './turn-usage'

import type { getRepositories } from '@/lib/repositories/factory'
import type { Character } from '@/lib/schemas/types'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import type { GeneratedImage, StreamingState, ToolMessage, ToolProcessingResult } from './types'

const logger = createServiceLogger('NativeToolLoop')

export interface RunNativeToolLoopOptions {
  repos: ReturnType<typeof getRepositories>
  chatId: string
  userId: string
  character: Character
  characterParticipant: { id: string }
  preGeneratedAssistantMessageId: string
  agentMode: ResolvedAgentMode
  /** Slate that primed the primary stream. The loop builds on top via copy. */
  formattedMessages: StreamOptions['messages']
  modelParams: Record<string, unknown>
  actualTools: unknown[]
  useNativeWebSearch: boolean
  toolContext: ToolExecutionContext
  /** Mutated in place. */
  streaming: StreamingState
  /** Mutated in place via `.push(...)`. */
  toolMessages: ToolMessage[]
  /** Mutated in place via `.push(...)`. */
  generatedImagePaths: GeneratedImage[]
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  preservePartialOnError: (error: unknown, brokenFrom?: number) => Promise<void>
}

const GHOST_WRAP_REJECTION_MESSAGE =
  "Rejected: submit_final_response was called on the first iteration without any accompanying task work or conversational prose this turn. The previous turn already concluded — do not re-wrap completed work. Respond to the user's current message directly, in character, as natural prose. You may use memory or other tools first if helpful, but only call submit_final_response after completing fresh agentic work that warrants a structured summary."

/**
 * The call the tool loop continues with: `streaming.effectiveCall` when a
 * failover substitute holds the turn, else the slate's primary values.
 */
export function effectiveToolLoopCall(opts: {
  streaming: StreamingState
  formattedMessages: StreamOptions['messages']
  modelParams: Record<string, unknown>
  actualTools: unknown[]
  useNativeWebSearch: boolean
}): Pick<RunNativeToolLoopOptions, 'formattedMessages' | 'modelParams' | 'actualTools' | 'useNativeWebSearch'> {
  const call = opts.streaming.effectiveCall
  if (!call) {
    return {
      formattedMessages: opts.formattedMessages,
      modelParams: opts.modelParams,
      actualTools: opts.actualTools,
      useNativeWebSearch: opts.useNativeWebSearch,
    }
  }
  logger.debug('Tool loop continues on the substitute\'s call shape', {
    profileId: opts.streaming.effectiveProfile.id,
    provider: opts.streaming.effectiveProfile.provider,
    toolCount: call.tools.length,
    toolMode: call.toolMode,
  })
  return {
    formattedMessages: call.messages,
    modelParams: call.modelParams,
    actualTools: call.tools,
    useNativeWebSearch: call.useNativeWebSearch,
  }
}

/**
 * Take out of the reply what a retry repeats of the refused try before it. The
 * retry begins at `retryFrom`; the thinking placed inside it moves with its text.
 */
function dropRepeatedOpening(streaming: StreamingState, refusedTry: string, retryFrom: number): void {
  const retry = streaming.fullResponse.slice(retryFrom)
  const repeated = repeatedOpeningLength(refusedTry, retry)
  if (repeated === 0) return
  logger.debug('A retry began as the refused reply before it had; keeping that once', { repeated, retryLength: retry.length })
  streaming.fullResponse = streaming.fullResponse.slice(0, retryFrom) + retry.slice(repeated)
  for (const segment of streaming.reasoningSegments ?? []) {
    if (segment.anchorOffset > retryFrom) segment.anchorOffset = Math.max(retryFrom, segment.anchorOffset - repeated)
  }
}

/**
 * Run the bounded native-tool loop, including agent-mode `submit_final_response`
 * extraction, the iteration-0 ghost-wrap guardrail, and the max-turns
 * force-final branch.
 */
export async function runNativeToolLoop(opts: RunNativeToolLoopOptions): Promise<void> {
  const {
    repos, chatId, userId, character, preGeneratedAssistantMessageId,
    agentMode, toolContext, streaming, toolMessages, generatedImagePaths,
    controller, encoder, preservePartialOnError,
  } = opts
  // A stand-in that took the turn continues on its own shape: its provider's
  // tools, its image-budgeted messages and its params (A15). The slate's
  // values are the primary's, and right only while the primary holds the turn.
  const { formattedMessages, modelParams, actualTools, useNativeWebSearch } = effectiveToolLoopCall(opts)

  // Initial state: the primary stream's slate + response is what the loop's
  // first iteration sees. `currentResponse` accumulates per-iteration content
  // for ghost-wrap and submit_final_response heuristics.
  let currentMessages: StreamOptions['messages'] = [...formattedMessages]
  let currentResponse = streaming.fullResponse
  let currentRawResponse: unknown = streaming.rawResponse

  const effectiveMaxTurns = agentMode.enabled ? agentMode.maxTurns : 5
  let toolIterations = 0
  // Tracks iterations in which the model actually invoked at least one
  // non-`submit_final_response` tool. Used to distinguish "model wrapped a
  // turn that included real agentic work" (replace prose with args.response,
  // the polished summary) from "model spuriously wrapped a conversational
  // turn with a stale-feeling 'task completed' payload" (preserve prose).
  // The latter shows up in autonomous rooms once the chat history contains
  // a few legitimate submit_final_response calls — the model pattern-matches
  // and keeps wrapping every other turn even when it's purely roleplay.
  let realWorkIterations = 0
  let agentModeCompleted = false
  const mayAskAgain = createCutOffRetryRule()
  // The last prose that came with nothing but refused calls. The reply keeps it,
  // so what the retry only repeats of it is dropped. A try with no words does
  // not clear it; one whose calls can be acted on does.
  let refusedTry = ''
  const noteRefusedTry = (...asked: Parameters<typeof callsCanBeActedOn>) => {
    if (callsCanBeActedOn(...asked)) refusedTry = ''
    else if (currentResponse.trim()) refusedTry = currentResponse
  }
  // Only the research flavour is offered submit_final_response; an
  // in-character turn ends when the model stops calling tools.
  const submitOffered = agentMode.enabled && agentMode.flavor === 'research'

  while (currentRawResponse && toolIterations < effectiveMaxTurns) {
    // The operator's hard stop: tools already run stay run, but no further
    // call starts — not even one the model finished asking for.
    if (isCurrentTurnStopped()) {
      logger.info('Native tool loop halted: the operator stopped the turn', { chatId, toolIterations })
      break
    }
    // Truncation guard: if the response hit the output-token ceiling, or ended
    // mid-call with no reason given, the tool call it emitted was cut off
    // mid-arguments and cannot be trusted — executing a half-parsed call
    // crashes path resolution (undefined `path`) or silently writes truncated
    // content. Reject the whole batch below and ask the model again.
    const { toolCalls, cutOff } = readRequestedToolCalls(currentRawResponse, streaming.effectiveProfile.provider)
    if (toolCalls.length === 0) break
    if (!mayAskAgain(cutOff)) break

    // Prose offset where the model paused to call this batch's tools: the length
    // of everything streamed so far. The continuation re-stream below appends to
    // `streaming.fullResponse`, so capturing here pins the call to the boundary
    // between the prose that preceded it and the prose that follows. Stamped onto
    // each resulting tool message so the Salon UI can splice the block back in.
    const batchAnchor = streaming.fullResponse.length

    // An answer that cannot be read is no answer: the model is told, and asked again.
    const submitFinalCall = submitOffered
      ? toolCalls.find(tc => tc.name === 'submit_final_response' && !tc.argumentsUnreadable)
      : undefined
    const nonSubmitToolCalls = submitFinalCall
      ? toolCalls.filter(tc => tc.name !== 'submit_final_response')
      : toolCalls

    // Ghost-wrap guardrail: an iteration-0, sole submit_final_response with
    // no accompanying prose is almost always re-wrapping a previously-
    // concluded turn rather than responding to the current message.
    const isGhostWrapUp =
      !!submitFinalCall &&
      toolIterations === 0 &&
      toolCalls.length === 1 &&
      !(currentResponse && currentResponse.trim().length > 0)

    if (submitFinalCall && !isGhostWrapUp && !cutOff) {
      // Process sibling tool calls *first* so they don't get silently dropped.
      // The old logic broke on submit_final_response before any other tool in
      // the same response could run — meaning `[edit_file, submit_final_response]`
      // would lose the file edit.
      if (nonSubmitToolCalls.length > 0) {
        const siblingResults = await processToolCalls(
          nonSubmitToolCalls,
          toolContext,
          controller,
          encoder,
          { characterName: character.name, characterId: character.id },
        )
        // Close any pending reasoning run before this tool batch, then stamp
        // both the prose anchor and the shared turn sequence so the Salon
        // interleaves thinking/tool/thinking in true emission order.
        flushReasoningSegment(streaming)
        const siblingSeq = nextTurnSeq(streaming)
        for (const tm of siblingResults.toolMessages) { tm.anchorOffset = batchAnchor; tm.seq = siblingSeq }
        toolMessages.push(...siblingResults.toolMessages)
        generatedImagePaths.push(...siblingResults.generatedImagePaths)
        // The answer may say that the calls were made. As with any stopped
        // turn, what streamed is the reply.
        if (stopLeftCallsUnrun(siblingResults.toolMessages)) {
          logger.info('Final answer not filed: the operator stopped the turn before the calls beside it had run', { chatId, toolIterations })
          break
        }
        realWorkIterations++
      }

      const args = submitFinalCall.arguments as { response?: unknown; summary?: string; confidence?: number }
      agentModeCompleted = true

      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'agent_completed',
        message: 'Agent completed task',
        characterName: character.name,
        characterId: character.id,
      }))

      if (realWorkIterations === 0) {
        // No real tool work happened this turn — preserve the streamed prose
        // instead of letting args.response overwrite it. Protects against the
        // autonomous-room "replay the completion summary every other turn"
        // pattern.
        logger.info('Agent mode completed via submit_final_response — preserving streamed prose (no real work this turn)', {
          chatId,
          iterations: toolIterations,
          proseLength: currentResponse.length,
          suppressedFinalResponseLength: submitFinalResponseText(args.response, '').length,
          summary: args.summary,
          confidence: args.confidence,
        })
      } else {
        const agentFinalResponse = submitFinalResponseText(args.response, currentResponse)
        logger.info('Agent mode completed via submit_final_response', {
          chatId,
          iterations: toolIterations,
          responseLength: agentFinalResponse.length,
          summary: args.summary,
          confidence: args.confidence,
        })
        // The structured final answer replaces the streamed prose wholesale, so
        // every captured prose offset now points into text that no longer exists.
        // Drop them — the tool blocks fall back to bottom-of-bubble rendering.
        if (agentFinalResponse !== currentResponse) {
          for (const tm of toolMessages) tm.anchorOffset = undefined
          // The structured answer replaces the prose wholesale, so reasoning
          // offsets no longer map. Drop the positioned segments; the flat
          // reasoningContent still renders as a single leading thinking block.
          streaming.reasoningSegments = undefined
        }
        streaming.fullResponse = agentFinalResponse
      }
      break
    }

    toolIterations++

    if (agentMode.enabled) {
      const toolNames = toolCalls.map(tc => tc.name)
      const iterationSummary = generateIterationSummary(toolIterations, toolNames, currentResponse)

      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'agent_iteration',
        message: iterationSummary,
        characterName: character.name,
        characterId: character.id,
      }))

      await repos.chats.update(chatId, { agentTurnCount: toolIterations })
    }

    let results: ToolProcessingResult
    if (cutOff) {
      // The reply ended before the model finished its tool
      // arguments. Don't execute the half-parsed call(s); return a recoverable
      // failure per call (each tool_use needs a matching tool_result for
      // providers that pair them by callId) explaining the cut-off, then
      // re-stream so the model can retry smaller.
      logger.warn('Tool call(s) cut off — not executing', {
        cutOff,
        chatId,
        toolNames: toolCalls.map(tc => tc.name),
        iterations: toolIterations,
      })
      results = cutOffToolResults(toolCalls, cutOff)
    } else if (isGhostWrapUp && submitFinalCall) {
      logger.info('[AgentMode] Rejecting iteration-0 submit_final_response with no prior work this turn', {
        chatId,
        rejectedResponseLength: (submitFinalCall.arguments as { response?: string }).response?.length,
      })
      results = {
        toolMessages: [{
          toolName: 'submit_final_response',
          success: false,
          content: GHOST_WRAP_REJECTION_MESSAGE,
          callId: submitFinalCall.callId,
          arguments: submitFinalCall.arguments,
        }],
        generatedImagePaths: [],
      }
    } else {
      results = await processToolCalls(toolCalls, toolContext, controller, encoder, { characterName: character.name, characterId: character.id })
      // Any non-ghost-wrap iteration that reaches this branch processed
      // non-`submit_final_response` tool calls (we'd be in the submit-accept
      // branch above otherwise). Count it as real work for the prose-
      // preservation gate. A batch nobody could read ran nothing.
      if (!allArgumentsUnreadable(toolCalls)) realWorkIterations++
    }
    flushReasoningSegment(streaming)
    const batchSeq = nextTurnSeq(streaming)
    for (const tm of results.toolMessages) { tm.anchorOffset = batchAnchor; tm.seq = batchSeq }
    toolMessages.push(...results.toolMessages)
    generatedImagePaths.push(...results.generatedImagePaths)

    // Reconstruct the assistant turn + tool results through the shared threading
    // helpers so providers can re-pair their native tool-use blocks. When any
    // call carries a callId the assistant turn gets the full toolCalls array and
    // each result is a native `tool` message; otherwise results fall back to
    // `[Tool Result: …]` user text. (Same primitive the Brahma Console uses.)
    currentMessages = [
      ...currentMessages,
      ...buildAssistantToolCallMessages(toolCalls, currentResponse, {
        reasoningContent: streaming.reasoningContent,
        thoughtSignature: streaming.thoughtSignature,
        // The blocks of the response that made these calls (#548): written
        // beside `currentRawResponse` by whichever stream produced it.
        thinkingBlocks: streaming.thinkingBlocks,
      }),
      ...buildToolResultMessages(results.toolMessages),
    ]

    // "Running X..." statuses are emitted inside processToolCalls; reset the
    // user-visible stage before the follow-up stream kicks off.
    safeEnqueue(controller, encodeStatusEvent(encoder, {
      stage: 'sending',
      message: `Sending to ${character.name}...`,
      characterName: character.name,
      characterId: character.id,
    }))

    noteRefusedTry(toolCalls, cutOff)
    currentResponse = ''
    currentRawResponse = null

    let emittedStreamingStatus = false
    const continuationFrom = streaming.fullResponse.length
    try {
      for await (const chunk of streamMessage({
        messages: currentMessages,
        connectionProfile: streaming.effectiveProfile,
        apiKey: streaming.effectiveApiKey,
        modelParams,
        tools: actualTools,
        useNativeWebSearch,
        userId,
        messageId: preGeneratedAssistantMessageId,
        chatId,
        characterId: character.id,
      })) {
        applyReasoningChunk(streaming, chunk, controller, encoder)
        if (chunk.content) {
          if (!emittedStreamingStatus) {
            emittedStreamingStatus = true
            safeEnqueue(controller, encodeStatusEvent(encoder, {
              stage: 'streaming',
              message: `${character.name} is responding...`,
              characterName: character.name,
              characterId: character.id,
            }))
          }
          flushReasoningSegment(streaming)
          currentResponse += chunk.content
          streaming.fullResponse += chunk.content
          safeEnqueue(controller, encodeContentChunk(encoder, chunk.content))
        }

        if (chunk.done) {
          addCallUsage(streaming, chunk)
          streaming.attachmentResults = chunk.attachmentResults || null
          currentRawResponse = chunk.rawResponse
          streaming.rawResponse = chunk.rawResponse
          streaming.thinkingBlocks = chunk.thinkingBlocks
          if (chunk.thoughtSignature) {
            streaming.thoughtSignature = chunk.thoughtSignature
          }
          flushReasoningSegment(streaming)
        }
      }
      dropRepeatedOpening(streaming, refusedTry, continuationFrom)
    } catch (toolLoopStreamError) {
      dropRepeatedOpening(streaming, refusedTry, continuationFrom)
      await preservePartialOnError(toolLoopStreamError, continuationFrom)
      throw toolLoopStreamError
    }

    // Silent tool use (raw response but no streamed text) needs an explicit
    // status so the user knows the model is mid-work.
    if (!emittedStreamingStatus && currentRawResponse) {
      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'processing_tools',
        message: `${character.name} is using tools...`,
        characterName: character.name,
        characterId: character.id,
      }))
    }
  }

  // The loop can end on the count with the last reply unread. Prose that asks
  // for no tool is the finished turn, already in `streaming.fullResponse`:
  // asking again would write the turn twice.
  const outOfRounds = toolIterations >= effectiveMaxTurns && !agentModeCompleted
  const unread = outOfRounds && currentRawResponse
    ? readRequestedToolCalls(currentRawResponse, streaming.effectiveProfile.provider)
    : null
  const asksForTools = !!unread && unread.toolCalls.length > 0
  const answeredOnLastRound = outOfRounds && !asksForTools && currentResponse.trim().length > 0

  if (answeredOnLastRound) {
    logger.debug('The last allowed tool round already gave the reply; no final pass needed', {
      chatId,
      iterations: toolIterations,
      maxTurns: effectiveMaxTurns,
      responseLength: currentResponse.length,
    })
  } else if (asksForTools && !mayAskAgain(unread.cutOff)) {
    // The final pass would be a third try after two filtered replies in a row.
    logger.info('The provider filtered the last two replies; no final pass', { chatId, iterations: toolIterations })
  } else if (outOfRounds) {
    if (agentMode.enabled) {
      if (unread) noteRefusedTry(unread.toolCalls, unread.cutOff)
      logger.info('Agent mode max turns reached, forcing final response', {
        chatId,
        iterations: toolIterations,
        maxTurns: effectiveMaxTurns,
        flavor: agentMode.flavor,
      })

      safeEnqueue(controller, encodeStatusEvent(encoder, {
        stage: 'agent_force_final',
        message: 'Requesting final response...',
        characterName: character.name,
        characterId: character.id,
      }))

      const finalFrom = streaming.fullResponse.length
      let submittedFinal = false
      const forceFinalMessage = buildForceFinalMessage(agentMode.flavor)
      currentMessages = [
        ...currentMessages,
        ...buildAssistantTextMessages(currentResponse, { thoughtSignature: streaming.thoughtSignature, reasoningContent: streaming.reasoningContent }),
        { role: 'user' as const, content: forceFinalMessage, thoughtSignature: undefined, reasoningContent: undefined, name: undefined },
      ]

      try {
        for await (const chunk of streamMessage({
          messages: currentMessages,
          connectionProfile: streaming.effectiveProfile,
          apiKey: streaming.effectiveApiKey,
          modelParams,
          tools: actualTools,
          useNativeWebSearch,
          userId,
          messageId: preGeneratedAssistantMessageId,
          chatId,
        })) {
          applyReasoningChunk(streaming, chunk, controller, encoder)
          if (chunk.content) {
            flushReasoningSegment(streaming)
            streaming.fullResponse += chunk.content
            safeEnqueue(controller, encodeContentChunk(encoder, chunk.content))
          }

          if (chunk.done) {
            addCallUsage(streaming, chunk)
            streaming.attachmentResults = chunk.attachmentResults || null
            streaming.rawResponse = chunk.rawResponse
            streaming.thinkingBlocks = chunk.thinkingBlocks
            if (chunk.thoughtSignature) {
              streaming.thoughtSignature = chunk.thoughtSignature
            }
            flushReasoningSegment(streaming)

            // If the force-final call still contains submit_final_response,
            // promote its `response` arg over whatever streamed.
            if (submitOffered && chunk.rawResponse) {
              const finalToolCalls = detectToolCallsInResponse(chunk.rawResponse, streaming.effectiveProfile.provider)
              const submitCall = finalToolCalls.find(tc => tc.name === 'submit_final_response')
              if (submitCall) {
                const submitted = submitFinalResponseText(submitCall.arguments.response, '')
                if (submitted) {
                  // Structured answer replaces the streamed prose — captured
                  // offsets no longer map. Drop them (bottom-of-bubble fallback).
                  for (const tm of toolMessages) tm.anchorOffset = undefined
                  // Reasoning offsets are invalid too — drop the segments; the
                  // flat reasoningContent still renders as a leading block.
                  streaming.reasoningSegments = undefined
                  streaming.fullResponse = submitted
                  submittedFinal = true
                }
              }
            }
          }
        }
        if (!submittedFinal) dropRepeatedOpening(streaming, refusedTry, finalFrom)
      } catch (forceFinalStreamError) {
        if (!submittedFinal) dropRepeatedOpening(streaming, refusedTry, finalFrom)
        await preservePartialOnError(forceFinalStreamError, finalFrom)
        throw forceFinalStreamError
      }
    } else {
      logger.warn('Max tool iterations reached', { iterations: toolIterations, chatId })
    }
  }
}
