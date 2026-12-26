/**
 * Tool-loop core — the per-turn agent loop shared by the console engine
 * (`lib/services/console-engine/engine.ts`) and the one-shot tool loop
 * (`./one-shot-loop.ts`).
 *
 * Both run "model → tools → model … → one answer" on a character-less slate.
 * This module owns everything that is the same in both, so a fix lands once:
 *
 *  - the tool mode (native or text-block; `simple-json` downgrades to
 *    text-block) and the tool-instruction block for the system prompt;
 *  - each turn: the forced final message on the last turn, else the research
 *    guard's nudge; the model call; tool-call detection (native or text-block);
 *    the `submit_final_response` completion (as a call or as raw JSON text);
 *  - the cut-off guard: no call runs from a reply that reached its output limit,
 *    or that ended mid-call with no finish reason (#1091); the model is told so
 *    and asked again while turns remain;
 *  - the stuck-loop guard (a repeated normalized call signature, or tool steps
 *    that surface nothing new) and the content-only recovery turn it threads;
 *  - threading the assistant tool-call turn and its results, running the calls
 *    through `processToolCalls`, and feeding the research guard.
 *
 * What differs stays with the caller, as options and hooks: what is streamed
 * to the operator while the model speaks, what is persisted (the console saves
 * every turn; the one-shot loop saves nothing), the stuck nudge's wording and
 * log line, the tool context, abort handling, and the salvage when the run
 * ends with no answer.
 *
 * @module services/agent-loop/tool-loop-core
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { LLMLogType } from '@/lib/schemas/llm-log.types'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import {
  processToolCalls,
  type StreamController,
} from '@/lib/services/chat-message/tool-execution.service'
import { cutOffToolResults, readRequestedToolCalls, type ToolCallCutOff } from '@/lib/services/chat-message/requested-tool-calls'
import {
  buildAssistantToolCallMessage,
  buildToolResultMessages,
  type ThreadedMessage,
} from '@/lib/services/chat-message/tool-call-threading'
import {
  buildNativeToolSystemInstructions,
  checkShouldUseTextBlockTools,
  buildTextBlockSystemInstructions,
  parseTextBlocksFromResponse,
  stripTextBlockMarkersFromResponse,
  type TextBlockEnabledToolOptions,
} from '@/lib/services/chat-message/pseudo-tool.service'
import { hasTextBlockMarkers } from '@/lib/tools'
import {
  buildAgentModeInstructions,
  buildForceFinalMessage,
  extractSubmitFinalResponseFromText,
  type AgentInstructionKind,
} from '@/lib/services/chat-message/agent-mode-resolver.service'
import { normalizeToolCallSignature, type ResearchLoopGuard } from '@/lib/services/console-engine/loop-guard'
import { profileParams } from '@/lib/llm/cheap-llm'
import { endedWithoutFinishReason, extractFinishReason } from '@/lib/llm/extract-finish-reason'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('ToolLoopCore')

/** Consecutive duplicate / stale tool iterations before forcing a final answer. */
export const MAX_DUPLICATE_TOOL_CALLS = 2

/** A tool call as the loop handles it (native, or parsed from text blocks). */
export type LoopToolCall = { name: string; arguments: Record<string, unknown>; callId?: string }

/** One model call's token usage, as the provider reported it (last chunk wins). */
export type LoopTurnUsage = { promptTokens?: number; completionTokens?: number; totalTokens?: number }

/** Token usage summed over every model call of a run. */
export interface LoopUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

// ============================================================================
// Tool mode and instructions
// ============================================================================

/**
 * Whether this profile runs text-block (pseudo) tools rather than native ones.
 * `simple-json` downgrades to text-block: neither loop implements the
 * simple-json continuation.
 */
export function resolveLoopUsesTextBlockTools(
  connectionProfile: ConnectionProfile,
  modelSupportsNativeTools: boolean,
): boolean {
  const profilePseudoToolMode = (connectionProfile as { pseudoToolMode?: 'auto' | 'native' | 'simple-json' | 'text-block' }).pseudoToolMode
  const effectivePseudoToolMode: 'auto' | 'native' | 'text-block' =
    profilePseudoToolMode === 'simple-json' ? 'text-block' : (profilePseudoToolMode ?? 'auto')
  return checkShouldUseTextBlockTools(modelSupportsNativeTools, effectivePseudoToolMode)
}

/**
 * The tool-mode half of the instruction block: text-block or native tool
 * instructions when any tools were built, else empty. `textBlockOptions` is
 * read only in text-block mode.
 */
export function buildLoopToolModeInstructions(opts: {
  useTextBlockTools: boolean
  toolCount: number
  textBlockOptions: () => TextBlockEnabledToolOptions
}): string {
  if (opts.useTextBlockTools && opts.toolCount > 0) {
    return buildTextBlockSystemInstructions(opts.textBlockOptions())
  }
  if (opts.toolCount > 0) {
    return buildNativeToolSystemInstructions('assistant')
  }
  return ''
}

/** Append the agent-mode instructions for the turn budget to the tool-mode block. */
export function appendAgentModeInstructions(
  toolInstructions: string,
  maxAgentTurns: number,
  agentKind: AgentInstructionKind,
): string {
  const agentInstructions = buildAgentModeInstructions(maxAgentTurns, agentKind)
  return toolInstructions ? `${toolInstructions}\n\n${agentInstructions}` : agentInstructions
}

// ============================================================================
// The stuck-loop guard
// ============================================================================

/**
 * Stuck-loop detection. Two complementary signals, because models evade an
 * exact-arguments check by perturbing the query (whitespace, `COLLATE NOCASE`,
 * an extra `OR …`) while getting the identical result every time:
 *   1. call signatures — normalized (whitespace/case folded) and counted;
 *   2. stale steps — consecutive tool steps that surfaced NO result the model
 *      had not already seen, which catches semantically-different queries that
 *      keep returning the same rows.
 */
export class StuckLoopTracker {
  private readonly callHistory: string[] = []
  private readonly seenResultFingerprints = new Set<string>()
  private staleSteps = 0
  /** The most recent tool result text, reminded verbatim in the stuck nudge. */
  lastToolResultText = ''

  /** Record a step's calls; whether it reads as stuck, and why. */
  check(toolCalls: LoopToolCall[]): { stuck: boolean; duplicateCount: number; staleIterations: number } {
    const callSignature = normalizeToolCallSignature(toolCalls)
    const duplicateCount = this.callHistory.filter((sig) => sig === callSignature).length
    this.callHistory.push(callSignature)
    const stuck = duplicateCount >= MAX_DUPLICATE_TOOL_CALLS || this.staleSteps >= MAX_DUPLICATE_TOOL_CALLS
    return { stuck, duplicateCount, staleIterations: this.staleSteps }
  }

  /** Record a step's results: a step is stale when every result was seen before. */
  recordResults(results: ReadonlyArray<{ toolName: string; success: boolean; content: string }>): void {
    let producedNewInfo = false
    for (const tm of results) {
      this.lastToolResultText = tm.content
      const fingerprint = `${tm.toolName}:${tm.success}:${tm.content}`
      if (!this.seenResultFingerprints.has(fingerprint)) {
        this.seenResultFingerprints.add(fingerprint)
        producedNewInfo = true
      }
    }
    this.staleSteps = producedNewInfo ? 0 : this.staleSteps + 1
  }

  /** The reminder of the data already received, appended to the stuck nudge. */
  dataReminder(): string {
    return this.lastToolResultText
      ? `\n\nHere is the data you already received from your previous tool call:\n${this.lastToolResultText}`
      : ''
  }
}

// ============================================================================
// The loop
// ============================================================================

/** What a turn that is about to run tools hands its caller. */
export interface ToolStepInfo {
  turn: number
  toolCalls: LoopToolCall[]
  /** The model's prose for this turn (markers stripped in text-block mode). */
  response: string
  usage: LoopTurnUsage | undefined
}

export interface ToolLoopCoreOptions {
  /** Owned by the caller and mutated in place: the system prompt, history, then every turn. */
  messages: ThreadedMessage[]
  connectionProfile: ConnectionProfile
  apiKey: string
  userId: string
  /**
   * The chat the run's model calls are logged and accounted to. Null when the
   * run was made for no chat; never an id no chat has.
   */
  chatId: string | null
  /** Correlates the log lines of a run that may have no chat. */
  runId?: string
  /** LLM log row type; unset → `streamMessage`'s default. */
  logType?: LLMLogType
  /** The slate `buildTools` returned. */
  tools: unknown[]
  modelSupportsNativeTools: boolean
  useTextBlockTools: boolean
  useNativeWebSearch: boolean
  maxAgentTurns: number
  agentKind: AgentInstructionKind
  /** The research kit's soft guards, when the kind runs them. */
  researchGuard: ResearchLoopGuard | null
  /** The user-role message that follows the content-only turn when the loop is stuck (the data reminder is appended). */
  stuckNudge: string
  /** The tool context for one step; called per step. */
  toolContext: () => ToolExecutionContext
  /** Where tool frames go (required — a loop nobody can watch is not offered). */
  controller: StreamController
  encoder: TextEncoder
  /** Status-event attribution for `processToolCalls`. */
  statusContext?: { characterName: string; characterId: string }
  /** Checked between turns and while streaming; an abort ends the loop. */
  signal?: AbortSignal
  /** A label for the core's own debug lines. */
  logLabel: string
  hooks?: ToolLoopCoreHooks
}

export interface ToolLoopCoreHooks {
  /** The turn's cumulative reasoning so far (replace, don't append). */
  onReasoning?: (turnReasoning: string) => void
  /** A content delta from the model. */
  onContent?: (text: string) => void
  /** The model call has returned: the turn's whole reasoning and its usage. */
  onModelCallEnd?: (turn: { reasoning: string; usage: LoopTurnUsage | undefined }) => void
  /** `submit_final_response` carried an answer other than the turn's prose. */
  onSubmitFinalContent?: (content: string) => void
  /** The stuck guard fired; the loop threads the nudge and goes round. */
  onStuck?: (info: { turn: number; duplicateCount: number; staleIterations: number; toolCalls: LoopToolCall[] }) => void
  /** Before the assistant tool-call turn is threaded and the calls run. */
  beforeToolStep?: (step: ToolStepInfo) => void | Promise<void>
  /** A step produced tool messages; before they are threaded back to the model. */
  afterToolResults?: (result: Awaited<ReturnType<typeof processToolCalls>>) => void | Promise<void>
}

export type ToolLoopCoreResult =
  | {
      kind: 'done'
      /** The final answer text (submit_final_response unwrapped); may be empty. */
      response: string
      /** Model calls made, the forced final turn included. */
      turns: number
      toolsExecuted: number
      usage: LoopUsage
      lastToolResultText: string
      /** The provider's finish reason on the answering turn, when one ended the loop. */
      finishReason: string | null
      /**
       * The answering reply gave no finish reason, from a provider that always
       * gives one: `response` may be missing its ending (#1107). Not the same as
       * a null `finishReason`, which some compatible servers always leave.
       */
      endedWithoutReason: boolean
    }
  | { kind: 'aborted'; phase: 'between-turns' | 'mid-stream'; turns: number }

/**
 * Run the agent loop to an answer (or an abort). Never salvages: a run that
 * ends with no answer returns an empty `response` and the caller words it.
 */
/**
 * The text a `submit_final_response` call submits. Its `response` argument is
 * model-written and not always a string: a non-empty string is taken as is,
 * an object or array is written out as JSON, and anything else (empty,
 * missing, a number) falls back to the prose the model wrote around the call.
 * A non-string must never become the response: the text helpers downstream
 * (`extractSubmitFinalResponseFromText`) call string methods on it.
 */
export function submitFinalResponseText(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value.length > 0 ? value : fallback
  if (value !== null && typeof value === 'object') {
    try {
      const json = JSON.stringify(value, null, 2)
      logger.debug('submit_final_response carried a non-string response; writing it out as JSON', {
        kind: Array.isArray(value) ? 'array' : 'object',
        length: json?.length ?? 0,
      })
      if (typeof json === 'string' && json.length > 0) return json
    } catch (error) {
      logger.debug('submit_final_response response could not be written out as JSON; using the prose', {
        error: getErrorMessage(error),
      })
    }
    return fallback
  }
  if (value !== undefined && value !== null) {
    logger.debug('submit_final_response carried a non-text response; using the prose', { type: typeof value })
  }
  return fallback
}

export async function runToolLoopCore(opts: ToolLoopCoreOptions): Promise<ToolLoopCoreResult> {
  const {
    messages,
    connectionProfile,
    apiKey,
    userId,
    chatId,
    runId,
    logType,
    modelSupportsNativeTools,
    useTextBlockTools,
    useNativeWebSearch,
    maxAgentTurns,
    agentKind,
    researchGuard,
    signal,
    logLabel,
  } = opts
  const hooks = opts.hooks ?? {}
  // Native tools only when supported and not in text-block mode.
  const effectiveTools = (!useTextBlockTools && modelSupportsNativeTools) ? opts.tools : []
  const stuck = new StuckLoopTracker()
  const usage: LoopUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }

  let agentTurnCount = 0
  let fullResponse = ''
  let finishReason: string | null = null
  let endedWithoutReason = false
  let toolsExecuted = 0

  while (agentTurnCount <= maxAgentTurns) {
    if (signal?.aborted) {
      return { kind: 'aborted', phase: 'between-turns', turns: agentTurnCount }
    }
    agentTurnCount++

    if (agentTurnCount === maxAgentTurns) {
      messages.push({ role: 'user', content: buildForceFinalMessage(agentKind) })
    } else if (researchGuard) {
      const nudge = researchGuard.takeNudge()
      if (nudge) messages.push({ role: 'user', content: nudge })
    }

    let currentResponse = ''
    let turnReasoning = ''
    let rawResponse: unknown = null
    // Carried on the assistant tool-call turn of the follow-up stream —
    // required by providers (e.g. Anthropic) that pair the thinking block with
    // the tool-use turn within a request.
    let turnThoughtSignature: string | undefined
    // This response's own thinking blocks (Anthropic, #548): handed back,
    // opaque, on the assistant tool-call turn below and nowhere else.
    let turnThinkingBlocks: unknown[] | undefined
    let turnUsage: LoopTurnUsage | undefined

    for await (const chunk of streamMessage({
      messages,
      connectionProfile,
      apiKey,
      // The profile's own parameters (prompt-cache breakpoints, thinking,
      // max tokens) — an empty object here left every Anthropic call in the
      // loop uncached.
      modelParams: profileParams(connectionProfile) ?? {},
      tools: effectiveTools,
      // The profile's native web search, unless the surface shut the web
      // (`buildTools` decides; see `lib/llm/native-web-search.ts`).
      useNativeWebSearch,
      userId,
      chatId: chatId ?? undefined,
      logType,
    })) {
      // Leaving the for-await closes the provider stream where the SDK allows.
      if (signal?.aborted) break
      // Providers emit the cumulative thinking-so-far on each reasoning-bearing
      // chunk; last wins. DISPLAY ONLY / request-local continuation state —
      // never re-fed to a model as prose.
      if (chunk.reasoningContent && chunk.reasoningContent !== turnReasoning) {
        turnReasoning = chunk.reasoningContent
        hooks.onReasoning?.(turnReasoning)
      }
      if (chunk.content) {
        currentResponse += chunk.content
        hooks.onContent?.(chunk.content)
      }
      // Providers may repeat usage across chunks; the last one is the turn's.
      if (chunk.usage) turnUsage = chunk.usage
      if (chunk.rawResponse) rawResponse = chunk.rawResponse
      if (chunk.thoughtSignature) turnThoughtSignature = chunk.thoughtSignature
      if (chunk.thinkingBlocks) turnThinkingBlocks = chunk.thinkingBlocks
    }

    hooks.onModelCallEnd?.({ reasoning: turnReasoning, usage: turnUsage })
    researchGuard?.afterModelCall()
    if (turnUsage) {
      usage.promptTokens += turnUsage.promptTokens ?? 0
      usage.completionTokens += turnUsage.completionTokens ?? 0
      usage.totalTokens += turnUsage.totalTokens ?? 0
    }

    if (signal?.aborted) {
      return { kind: 'aborted', phase: 'mid-stream', turns: agentTurnCount }
    }

    // Detect tool calls (native or text-block).
    let hasToolCalls = false
    let toolCallsToProcess: LoopToolCall[] | null = null
    // Why native calls came in a reply that was cut off, or null. None of a
    // cut-off reply's calls is run, not even the whole ones (#1082, #1091).
    let callsCutOff: ToolCallCutOff | null = null

    if (modelSupportsNativeTools && !useTextBlockTools) {
      const requested = readRequestedToolCalls(rawResponse, connectionProfile.provider)
      if (requested.toolCalls.length > 0) {
        toolCallsToProcess = requested.toolCalls
        hasToolCalls = true
        callsCutOff = requested.cutOff
      }
    } else if (useTextBlockTools && hasTextBlockMarkers(currentResponse)) {
      const parsed = parseTextBlocksFromResponse(currentResponse)
      if (parsed.length > 0) {
        toolCallsToProcess = parsed
        hasToolCalls = true
        currentResponse = stripTextBlockMarkersFromResponse(currentResponse)
      }
    }

    if (callsCutOff && toolCallsToProcess) {
      const willRetry = agentTurnCount < maxAgentTurns
      logger.warn('Tool call(s) cut off; not running them', {
        cutOff: callsCutOff,
        surface: logLabel,
        chatId,
        runId,
        turn: agentTurnCount,
        maxAgentTurns,
        tools: toolCallsToProcess.map((tc) => tc.name),
        willRetry,
      })
      if (willRetry) {
        // Before the submit_final_response check on purpose: a cut-off answer
        // is not the answer while there is a turn left to finish it. The stuck
        // and research guards are not told of this step, because nothing ran:
        // cut-off calls all carry empty arguments and would read as repeats,
        // and the rejection is not data the model gathered. The turn budget
        // bounds the retries.
        await hooks.beforeToolStep?.({
          turn: agentTurnCount,
          toolCalls: toolCallsToProcess,
          response: currentResponse,
          usage: turnUsage,
        })
        messages.push(
          buildAssistantToolCallMessage(toolCallsToProcess, currentResponse, {
            reasoningContent: turnReasoning || undefined,
            thoughtSignature: turnThoughtSignature,
            thinkingBlocks: turnThinkingBlocks,
          }),
        )
        const rejected = cutOffToolResults(toolCallsToProcess, callsCutOff)
        await hooks.afterToolResults?.(rejected)
        messages.push(...buildToolResultMessages(rejected.toolMessages))
        continue
      }
    }

    // submit_final_response (agent-mode completion).
    let isSubmitFinal = toolCallsToProcess?.some((tc) => tc.name === 'submit_final_response') ?? false
    if (isSubmitFinal && toolCallsToProcess) {
      const submitCall = toolCallsToProcess.find((tc) => tc.name === 'submit_final_response')
      const finalContent = submitFinalResponseText(submitCall?.arguments?.response, currentResponse)
      if (finalContent && finalContent !== currentResponse) {
        hooks.onSubmitFinalContent?.(finalContent)
        currentResponse = finalContent
      }
      hasToolCalls = false

      // Calls sent BESIDE submit_final_response (#453) still run — the model
      // may have written a document or read a file in the same breath as it
      // answered, and its answer may say so. There is no follow-up turn, so
      // their results are recorded (afterToolResults) but never threaded back
      // to the model. `beforeToolStep` is skipped: it saves the turn's prose as
      // a tool-call message, and that prose is the final answer here.
      const sideCalls = toolCallsToProcess.filter((tc) => tc.name !== 'submit_final_response')
      if (sideCalls.length > 0 && !callsCutOff && !signal?.aborted) {
        logger.debug('Running tool calls sent beside submit_final_response', {
          surface: logLabel,
          chatId,
          runId,
          turn: agentTurnCount,
          tools: sideCalls.map((tc) => tc.name),
        })
        const sideResult = await processToolCalls(
          sideCalls,
          opts.toolContext(),
          opts.controller,
          opts.encoder,
          opts.statusContext,
        )
        toolsExecuted += sideCalls.length
        if (sideResult.toolMessages.length > 0) {
          await hooks.afterToolResults?.(sideResult)
          stuck.recordResults(sideResult.toolMessages)
        }
      }
    }

    // Fallback: submit_final_response emitted as raw JSON text.
    if (!isSubmitFinal && !hasToolCalls) {
      const extracted = extractSubmitFinalResponseFromText(currentResponse)
      if (extracted !== currentResponse) {
        isSubmitFinal = true
        currentResponse = extracted
        hasToolCalls = false
      }
    }

    if (hasToolCalls && !isSubmitFinal && toolCallsToProcess && agentTurnCount < maxAgentTurns) {
      const verdict = stuck.check(toolCallsToProcess)
      if (verdict.stuck) {
        hooks.onStuck?.({
          turn: agentTurnCount,
          duplicateCount: verdict.duplicateCount + 1,
          staleIterations: verdict.staleIterations,
          toolCalls: toolCallsToProcess,
        })
        // Content-only assistant turn — these calls are NOT executed, so an
        // attached tool-use block would be left unanswered for strict providers.
        messages.push({ role: 'assistant', content: currentResponse })
        messages.push({ role: 'user', content: `${opts.stuckNudge}${stuck.dataReminder()}` })
        continue
      }

      await hooks.beforeToolStep?.({
        turn: agentTurnCount,
        toolCalls: toolCallsToProcess,
        response: currentResponse,
        usage: turnUsage,
      })

      // Thread the assistant tool-call turn WITH its native tool_calls (paired
      // by callId on the next stream) so the model sees it already issued
      // them. Empty prose (native calls carry none) is handled by the helper.
      messages.push(
        buildAssistantToolCallMessage(toolCallsToProcess, currentResponse, {
          reasoningContent: turnReasoning || undefined,
          thoughtSignature: turnThoughtSignature,
          thinkingBlocks: turnThinkingBlocks,
        }),
      )

      const toolResult = await processToolCalls(
        toolCallsToProcess,
        opts.toolContext(),
        opts.controller,
        opts.encoder,
        opts.statusContext,
      )
      toolsExecuted += toolCallsToProcess.length
      researchGuard?.afterToolStep({
        thinking: `${turnReasoning}\n${currentResponse}`,
        callCount: toolCallsToProcess.length,
        results: toolResult.toolMessages,
      })

      if (toolResult.toolMessages.length > 0) {
        await hooks.afterToolResults?.(toolResult)
        // Pair each result back to its call (native `tool` role + toolCallId,
        // or `[Tool Result: …]` user text when the provider has no call IDs).
        messages.push(...buildToolResultMessages(toolResult.toolMessages))
        stuck.recordResults(toolResult.toolMessages)
      }

      continue
    }

    // No tool calls, or a final response — done.
    fullResponse = currentResponse
    finishReason = extractFinishReason(rawResponse)
    endedWithoutReason = endedWithoutFinishReason(rawResponse, connectionProfile.provider)
    break
  }

  // Models that output submit_final_response as JSON text.
  fullResponse = extractSubmitFinalResponseFromText(fullResponse)

  logger.debug('Tool loop ended', {
    surface: logLabel,
    chatId,
    runId,
    turns: agentTurnCount,
    toolsExecuted,
    answered: !!fullResponse.trim(),
    finishReason,
    endedWithoutReason,
  })
  return {
    kind: 'done',
    response: fullResponse,
    turns: agentTurnCount,
    toolsExecuted,
    usage,
    lastToolResultText: stuck.lastToolResultText,
    finishReason,
    endedWithoutReason,
  }
}
