/**
 * Text-Tool Loop Service
 *
 * Unifies the two "detect text-format tool calls in the streamed response →
 * execute them → re-stream a continuation" passes that the orchestrator runs
 * after its primary stream and native-tool loop have finished:
 *
 *   - **provider-text-markers**: catches spontaneous XML-style emissions that
 *     the provider plugin recognises (e.g. DeepSeek's `<function_calls>`,
 *     Gemini's `<tool_use>`). Detector/parser/stripper come from the active
 *     `getProvider(...)` plugin.
 *   - **text-block**: catches the prompt-injected `[[TOOL_NAME ...]]content[[/TOOL_NAME]]`
 *     format that every provider can emit. Detector/parser/stripper come from
 *     `pseudo-tool.service` and `@/lib/tools`.
 *
 * The pass is a no-op when the strategy reports no markers (or parses to an
 * empty list). Otherwise it executes the parsed tool calls via
 * `processToolCalls`, strips the markers from the response, builds a fresh
 * conversation slate (formattedMessages + stripped assistant turn + one
 * synthetic user message per tool result), and re-streams a continuation.
 * A reply that was cut off runs none of its calls: each is answered as not run,
 * in the strategy's framing, and the model is asked again within the same limit,
 * or once only when the provider's filter ended the reply.
 * On stream failure the partial continuation is preserved via the caller's
 * `preservePartialOnError` closure before the error re-throws.
 *
 * Mutations: `streaming.fullResponse` is rewritten to `<stripped>\n\n<continuation>`
 * (re-stripped at the end so any markers in the continuation are gone), and
 * `streaming.rawResponse` / `thoughtSignature` track the continuation chunks;
 * each continuation is added to `streaming.usage` / `cacheUsage`. `toolMessages` and `generatedImagePaths` are
 * pushed to in place. The orchestrator's bindings are passed by reference.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import {
  encodeContentChunk,
  encodeStatusEvent,
  safeEnqueue,
  streamMessage,
  applyReasoningChunk,
  type StreamOptions,
} from './streaming.service'
import { processToolCalls } from './tool-execution.service'
import { allArgumentsUnreadable, callsCanBeActedOn, createCutOffRetryRule, cutOffToolResults, repeatedOpeningLength, textToolCallCutOff } from './requested-tool-calls'
import { buildAssistantTextMessages } from './tool-call-threading'
import { addCallUsage } from './turn-usage'

import type { UnreadableCallForm } from '@/lib/tools/unreadable-call'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import type { GeneratedImage, StreamingState, ToolMessage } from './types'

const logger = createServiceLogger('TextToolLoop')

export interface ParsedTextToolCall {
  name: string
  arguments: Record<string, unknown>
  callId?: string
  /** The reply's text ends inside this call, and the parser mended it. */
  truncated?: true
  /** Its body was not JSON: `processToolCalls` answers it, and never runs it. */
  argumentsUnreadable?: true
  /** Set with it when not even the call itself could be read. */
  unreadableForm?: UnreadableCallForm
}

export interface TextToolStrategy {
  /** Identifies the pass for logging and the unsupported-strategy fallthrough. */
  name: 'provider-text-markers' | 'text-block' | 'simple-json'
  /** Returns true when the response contains markers this strategy can parse. */
  hasMarkers: (response: string) => boolean
  /** Parses tool calls out of the response. May return an empty array even
   * when {@link hasMarkers} returned true; the pass no-ops in that case. */
  parse: (response: string) => ParsedTextToolCall[]
  /** Removes the strategy's markers from the response. Called once on the
   * pre-continuation text *and* once on the final combined response. */
  strip: (response: string) => string
  /** The call a cut-off reply was still writing, for a protocol whose text shows
   * one. Asked only about a reply that was cut off. */
  parseUnfinished?: (response: string) => ParsedTextToolCall[]
  /** Removes that call, or what little there is of one, from the reply;
   * {@link strip} takes out the whole ones. */
  stripUnfinished?: (response: string) => string
  /** Formats a single tool result for inclusion in the continuation slate as
   * a synthetic `user`-role message. Each strategy frames results in the
   * style symmetric with the markers it just stripped. */
  formatToolResult: (toolName: string, content: string) => string
  /** Optional provider stop sequences to apply to the continuation re-stream.
   * The orchestrator is responsible for applying them to the *initial* stream;
   * the loop applies them here for the continuation. */
  stopSequences?: string[]
}

export interface RunTextToolPassOptions {
  chatId: string
  userId: string
  character: { id: string; name: string }
  preGeneratedAssistantMessageId: string
  strategy: TextToolStrategy
  /** Conversation slate that primed the initial stream. The continuation
   * starts from a fresh copy of this. */
  formattedMessages: StreamOptions['messages']
  modelParams: Record<string, unknown>
  /** Tools to expose during the continuation re-stream. The text-block pass
   * generally sends `[]` here (the text-block tools that produced the markers
   * shouldn't be re-offered as native tools); the provider-text-markers pass
   * generally sends the regular tool slate. */
  continuationTools: unknown[]
  /** Whether the continuation re-stream may use native web search. */
  continuationUseNativeWebSearch: boolean
  toolContext: ToolExecutionContext
  /** Mutated in place: `fullResponse`, `usage`, `cacheUsage`, `rawResponse`,
   * `thoughtSignature` are all rewritten by the continuation. */
  streaming: StreamingState
  /** Mutated in place via `.push(...)`. */
  toolMessages: ToolMessage[]
  /** Mutated in place via `.push(...)`. */
  generatedImagePaths: GeneratedImage[]
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  /** Idempotent partial-response preserver from the orchestrator. */
  preservePartialOnError: (error: unknown, brokenFrom?: number) => Promise<void>
}

/**
 * Cap on text-tool iterations per assistant turn. Mirrors the native-tool
 * loop's `effectiveMaxTurns` default (`native-tool-loop.service.ts:100`).
 */
const MAX_TEXT_TOOL_ITERATIONS = 5

/**
 * Number of *prior* identical tool-call signatures permitted before the loop
 * stops executing and asks the model to respond with what it already has.
 * `>= 2` prior matches means the current call is the third — same threshold
 * the help-chat orchestrator uses for stuck agents
 * (`help-chat/orchestrator.service.ts:335`).
 */
const MAX_DUPLICATE_TOOL_CALLS = 2

/**
 * Run text-tool detection-and-continuation up to {@link MAX_TEXT_TOOL_ITERATIONS}
 * times. No-ops when the initial response has no markers.
 *
 * Per iteration: parse markers, fingerprint the call set, refuse repeats past
 * the duplicate cap, otherwise execute the tools and re-stream a continuation
 * with the **un-stripped** assistant turn re-included so the model can see its
 * own tool call paired with the result it's now responding to. Streamed
 * content from every iteration is enqueued to the client in order; the final
 * `streaming.fullResponse` is the stripped concatenation suitable for storage.
 */
export async function runTextToolPass(opts: RunTextToolPassOptions): Promise<void> {
  const {
    chatId,
    userId,
    character,
    preGeneratedAssistantMessageId,
    strategy,
    formattedMessages,
    modelParams,
    continuationTools,
    continuationUseNativeWebSearch,
    toolContext,
    streaming,
    toolMessages,
    generatedImagePaths,
    controller,
    encoder,
    preservePartialOnError,
  } = opts

  if (!streaming.fullResponse) return
  const provider = streaming.effectiveProfile.provider
  const first = readTextCalls(strategy, streaming.fullResponse, streaming.rawResponse, provider)
  if (!first.found) {
    // Too little of a call may be there to be one, such as half its opening tag.
    // It is still no part of the reply.
    const kept = first.cutOff && strategy.stripUnfinished
      ? strategy.stripUnfinished(streaming.fullResponse)
      : streaming.fullResponse
    if (kept !== streaming.fullResponse) {
      logger.debug('Took the start of a tool call out of a cut-off reply', {
        chatId,
        strategy: strategy.name,
        removed: streaming.fullResponse.length - kept.length,
      })
      streaming.fullResponse = kept
    }
    return
  }

  // Raw (un-stripped) response from each stream pass — the primary stream
  // first, then each continuation. Stripped and joined at the end into the
  // user-visible message body.
  const rawResponses: string[] = [streaming.fullResponse]
  // The provider's own response behind each of them, which says how it ended.
  // One that never came stays undefined.
  const providerResponses: unknown[] = [streaming.rawResponse]
  // Accumulated (assistant, tool_result+) pairs sent back to the model on
  // every continuation. The assistant entries keep their `<tool_call>` markers
  // so the causal chain stays intact for the model — it sees its own request
  // sitting next to the result it's now reacting to.
  const ledger: typeof formattedMessages = []
  // JSON-stringified signatures of executed tool-call batches; same shape as
  // `help-chat/orchestrator.service.ts:428`.
  const toolCallHistory: string[] = []
  // Per executed batch: the tool messages it produced and the `rawResponses`
  // index of the segment whose markers triggered it. Resolved into prose
  // offsets in a single pass at final assembly.
  const pendingAnchors: Array<{ toolMessages: ToolMessage[]; segmentIndex: number }> = []
  let iterations = 0
  const mayAskAgain = createCutOffRetryRule()
  // The `rawResponses` indexes whose calls were all refused, so that the next
  // response is another try at the same words.
  const refusedTries = new Set<number>()

  // The last response broke off; the ones before it had finished, and what
  // they left open is prose.
  const preserveBrokenContinuation = async (error: unknown): Promise<void> => {
    const { text, segmentEndOffsets } = assembleStrippedWithOffsets(strategy, rawResponses, providerResponses, provider, refusedTries)
    streaming.fullResponse = text
    await preservePartialOnError(error, segmentEndOffsets[rawResponses.length - 2] ?? 0)
  }

  while (iterations < MAX_TEXT_TOOL_ITERATIONS) {
    // The operator's hard stop: a tool block that streamed before the stop is
    // left unexecuted, and no continuation is asked for.
    if (isCurrentTurnStopped()) {
      logger.info('Text tool loop halted: the operator stopped the turn', { chatId, iterations })
      break
    }
    const latest = rawResponses[rawResponses.length - 1]
    const requested = iterations === 0
      ? first
      : readTextCalls(strategy, latest, providerResponses[rawResponses.length - 1], provider)
    if (!requested.found) break

    const { cutOff } = requested
    const parsedToolCalls = requested.calls
    if (parsedToolCalls.length === 0) break
    if (!mayAskAgain(cutOff)) break

    const callSignature = JSON.stringify(
      parsedToolCalls.map(tc => ({ name: tc.name, arguments: tc.arguments }))
    )
    const duplicateCount = toolCallHistory.filter(s => s === callSignature).length

    // A cut-off batch never ran, so it is no repeat of one that was answered.
    if (!cutOff && duplicateCount >= MAX_DUPLICATE_TOOL_CALLS) {
      logger.warn('Text-tool loop: repeated identical tool calls; nudging model to respond', {
        chatId,
        characterName: character.name,
        strategy: strategy.name,
        iterations,
        duplicateCount: duplicateCount + 1,
        tools: parsedToolCalls.map(tc => tc.name),
      })

      // Don't execute the duplicate batch. Keep the assistant's repeated
      // request in the ledger so the model sees what it just tried, then
      // append a synthetic user nudge and re-stream once more for the final
      // response. Mirrors the help-chat dedupe nudge at
      // `help-chat/orchestrator.service.ts:447-453`.
      ledger.push(...buildAssistantTextMessages(latest, {
        thoughtSignature: streaming.thoughtSignature,
        reasoningContent: streaming.reasoningContent,
      }))
      ledger.push({
        role: 'user',
        content:
          `You have already called the same tool with the same arguments ` +
          `${duplicateCount + 1} times and received the same result each time. ` +
          `You already have the data you need — do NOT call any more tools. ` +
          `Respond now, in character, using what you've already learned.`,
        thoughtSignature: undefined,
        reasoningContent: undefined,
        name: undefined,
      })

      try {
        await streamContinuation({
          chatId,
          userId,
          character,
          preGeneratedAssistantMessageId,
          strategy,
          formattedMessages,
          ledger,
          modelParams,
          continuationTools,
          continuationUseNativeWebSearch,
          streaming,
          controller,
          encoder,
          rawResponses,
          providerResponses,
        })
      } catch (nudgeError) {
        await preserveBrokenContinuation(nudgeError)
        throw nudgeError
      }
      break
    }

    // Nor is one nobody could read: its next form may be a different mistake.
    if (!cutOff && !allArgumentsUnreadable(parsedToolCalls)) toolCallHistory.push(callSignature)
    if (!callsCanBeActedOn(parsedToolCalls, cutOff)) refusedTries.add(rawResponses.length - 1)
    iterations++

    logger.info(
      `Detected ${strategy.name === 'text-block' ? 'text-block' : 'text'} tool calls in response`,
      {
        iteration: iterations,
        count: parsedToolCalls.length,
        tools: parsedToolCalls.map(tc => tc.name),
        strategy: strategy.name,
        ...(strategy.name === 'provider-text-markers'
          ? { provider: streaming.effectiveProfile.provider }
          : {}),
      },
    )

    if (cutOff) {
      logger.warn('Text tool call(s) cut off; not running them', {
        cutOff,
        chatId,
        strategy: strategy.name,
        iteration: iterations,
        tools: parsedToolCalls.map(tc => tc.name),
      })
    }
    const results = cutOff
      ? cutOffToolResults(parsedToolCalls, cutOff)
      : await processToolCalls(
          parsedToolCalls,
          toolContext,
          controller,
          encoder,
          { characterName: character.name, characterId: character.id },
        )
    // Remember which assembled segment this batch's prose ends at — `latest` is
    // the segment that emitted the markers, and its continuation isn't pushed
    // until below. The actual offset is resolved once at final assembly so
    // strip() still runs exactly once per response, not once per batch.
    pendingAnchors.push({ toolMessages: results.toolMessages, segmentIndex: rawResponses.length - 1 })
    toolMessages.push(...results.toolMessages)
    generatedImagePaths.push(...results.generatedImagePaths)

    // Append the just-finished turn to the ledger. `latest` retains its
    // `<tool_call>` markers on purpose: stripping them here is what broke
    // continuations on simple-json (the model couldn't see why a tool_result
    // had appeared in a user turn).
    ledger.push(...buildAssistantTextMessages(latest, {
      thoughtSignature: streaming.thoughtSignature,
      reasoningContent: streaming.reasoningContent,
    }))
    for (const toolMsg of results.toolMessages) {
      ledger.push({
        role: 'user',
        content: strategy.formatToolResult(toolMsg.toolName, toolMsg.content),
        thoughtSignature: undefined,
        reasoningContent: undefined,
        name: undefined,
      })
    }

    try {
      await streamContinuation({
        chatId,
        userId,
        character,
        preGeneratedAssistantMessageId,
        strategy,
        formattedMessages,
        ledger,
        modelParams,
        continuationTools,
        continuationUseNativeWebSearch,
        streaming,
        controller,
        encoder,
        rawResponses,
        providerResponses,
      })
    } catch (continuationError) {
      await preserveBrokenContinuation(continuationError)
      throw continuationError
    }
  }

  if (iterations >= MAX_TEXT_TOOL_ITERATIONS) {
    logger.warn('Text-tool loop hit iteration cap', {
      chatId,
      characterName: character.name,
      strategy: strategy.name,
      iterations,
    })
  }

  const assembled = assembleStrippedWithOffsets(strategy, rawResponses, providerResponses, provider, refusedTries)
  streaming.fullResponse = assembled.text
  // Stamp each batch's tool messages with the prose offset where its emitting
  // segment ends — the boundary at which the block splices back into the bubble.
  for (const { toolMessages: batchToolMessages, segmentIndex } of pendingAnchors) {
    const anchor = assembled.segmentEndOffsets[segmentIndex]
    if (typeof anchor === 'number') {
      for (const tm of batchToolMessages) tm.anchorOffset = anchor
    }
  }
}

/**
 * The calls a reply asks for in this strategy's format, and why they cannot be
 * trusted. The failover asks it too, to tell an answer from a reply whose
 * calls this loop would refuse.
 */
export function readTextCalls(strategy: TextToolStrategy, response: string, providerResponse: unknown, provider: string) {
  const hasMarkers = strategy.hasMarkers(response)
  const parsed = hasMarkers ? strategy.parse(response) : []
  // The text shows a half-written call as a block that never closed
  // (Text-block) or as an object that never closed (Simple JSON).
  const cutOff = textToolCallCutOff(
    providerResponse,
    provider,
    () => parsed.some((call) => call.truncated) || (strategy.parseUnfinished?.(response) ?? []).length > 0,
  )
  const unfinished = cutOff ? strategy.parseUnfinished?.(response) ?? [] : []
  const calls = [...parsed, ...unfinished]
  // The provider's markup reader answers every whole block, one that cannot be
  // read included. With none, what looks like a marker is prose, and the strip,
  // which also closes up white space, must not touch the reply.
  const found = calls.length > 0 || (hasMarkers && strategy.name !== 'provider-text-markers')
  return { cutOff, found, calls }
}

/** A reply without this strategy's calls; a cut-off one also loses the call it was still writing. */
export function stripTextCalls(strategy: TextToolStrategy, response: string, cutOff: boolean): string {
  return strategy.strip(cutOff && strategy.stripUnfinished ? strategy.stripUnfinished(response) : response)
}

interface StreamContinuationArgs {
  chatId: string
  userId: string
  character: { id: string; name: string }
  preGeneratedAssistantMessageId: string
  strategy: TextToolStrategy
  formattedMessages: StreamOptions['messages']
  ledger: StreamOptions['messages']
  modelParams: Record<string, unknown>
  continuationTools: unknown[]
  continuationUseNativeWebSearch: boolean
  streaming: StreamingState
  controller: ReadableStreamDefaultController<Uint8Array>
  encoder: TextEncoder
  /** Appended to in place: a fresh empty string is pushed before the stream
   * begins, then each chunk's content is concatenated onto it. Lets the caller
   * recover partial content if the stream throws mid-iteration. */
  rawResponses: string[]
  /** Grows beside `rawResponses`; an entry is set when its stream has finished. */
  providerResponses: unknown[]
}

async function streamContinuation(args: StreamContinuationArgs): Promise<void> {
  const {
    chatId,
    userId,
    character,
    preGeneratedAssistantMessageId,
    strategy,
    formattedMessages,
    ledger,
    modelParams,
    continuationTools,
    continuationUseNativeWebSearch,
    streaming,
    controller,
    encoder,
    rawResponses,
    providerResponses,
  } = args

  safeEnqueue(controller, encodeStatusEvent(encoder, {
    stage: 'sending',
    message: `Sending to ${character.name}...`,
    characterName: character.name,
    characterId: character.id,
  }))

  const continuationMessages: typeof formattedMessages = [...formattedMessages, ...ledger]
  rawResponses.push('')
  providerResponses.push(undefined)
  // The earlier response says nothing about how this one ends.
  streaming.rawResponse = undefined
  const idx = rawResponses.length - 1

  for await (const chunk of streamMessage({
    messages: continuationMessages,
    connectionProfile: streaming.effectiveProfile,
    apiKey: streaming.effectiveApiKey,
    modelParams,
    tools: continuationTools,
    useNativeWebSearch: continuationUseNativeWebSearch,
    userId,
    messageId: preGeneratedAssistantMessageId,
    chatId,
    stop: strategy.stopSequences,
  })) {
    // Capture + live-forward reasoning. This pseudo-tool path doesn't grow
    // streaming.fullResponse live (chunks accumulate in rawResponses and the
    // prose is reassembled at the end), so we can't anchor positioned reasoning
    // segments reliably here — the flat reasoningContent renders as a single
    // leading thinking block instead. DISPLAY ONLY.
    applyReasoningChunk(streaming, chunk, controller, encoder)
    if (chunk.content) {
      rawResponses[idx] += chunk.content
      safeEnqueue(controller, encodeContentChunk(encoder, chunk.content))
    }

    if (chunk.done) {
      addCallUsage(streaming, chunk)
      streaming.rawResponse = chunk.rawResponse
      providerResponses[idx] = chunk.rawResponse
      // Kept beside the raw response it came with (#548). Text tools thread
      // no tool-call turn, so nothing here hands them back; a native loop
      // after this pass must not see an earlier response's blocks.
      streaming.thinkingBlocks = chunk.thinkingBlocks
      if (chunk.thoughtSignature) {
        streaming.thoughtSignature = chunk.thoughtSignature
      }
    }
  }
}

/**
 * Strip every raw response once, join the non-empty results with `\n\n`, and
 * record — for each original `rawResponses` index — the character offset at
 * which that segment ends in the joined string. Empty (filtered) segments take
 * the end offset of the last kept segment before them. Calling `strategy.strip`
 * exactly once per response keeps the costed strip count stable and lets the
 * tool loop resolve every batch's prose anchor from a single assembly pass.
 * A response that was cut off also loses the call it was still writing, and one
 * that was asked for after a reply whose calls were all refused loses the opening
 * it only repeats.
 */
function assembleStrippedWithOffsets(
  strategy: TextToolStrategy,
  rawResponses: string[],
  providerResponses: unknown[],
  provider: string,
  refusedTries: ReadonlySet<number>,
): { text: string; segmentEndOffsets: number[] } {
  const segmentEndOffsets: number[] = []
  const kept: string[] = []
  let runningLen = 0
  /** The last prose of the refused tries just before this response, if there were any. */
  let refusedTry = ''
  for (let i = 0; i < rawResponses.length; i++) {
    const cutOff = textToolCallCutOff(
      providerResponses[i], provider, () => (strategy.parseUnfinished?.(rawResponses[i]) ?? []).length > 0,
    )
    const stripped = stripTextCalls(strategy, rawResponses[i], cutOff !== null)
    const repeated = repeatedOpeningLength(refusedTry, stripped)
    const segment = stripped.slice(repeated)
    if (segment.trim().length > 0) {
      // A retry goes on where it stopped repeating, with the space it wrote there.
      if (kept.length > 0 && repeated === 0) kept.push('\n\n')
      kept.push(segment)
      runningLen = kept.reduce((length, part) => length + part.length, 0)
    }
    segmentEndOffsets[i] = runningLen
    if (!refusedTries.has(i)) refusedTry = ''
    else if (stripped.trim()) refusedTry = stripped
  }
  return { text: kept.join(''), segmentEndOffsets }
}
