/**
 * One-shot tool loop — a non-persisting agent loop shared by every surface that
 * needs "one request → tools → one answer" with nothing written to a chat.
 *
 * Callers:
 *  - `runScenarioBuilder` (`lib/services/scenario-builder/scenario-builder.service.ts`)
 *    — The Host setting a scene; live SSE controller, pre-built mount pool.
 *  - `runAtlasLoreDraft` (`lib/services/atlas-lore/atlas-lore.service.ts`) —
 *    Brahma drafting an Atlas entry; live SSE controller, operator surface.
 *  - `runWardrobeInstructionDesign`
 *    (`lib/services/wardrobe-design/wardrobe-design.service.ts`) — Aurora
 *    designing an outfit from instructions; live SSE controller, operator
 *    surface and the web, all under a read ceiling.
 *  - `runBrahmaQuery` (`lib/services/brahma-console/one-shot.service.ts`) —
 *    Brahma consulted as a Carina answerer; an agent run, operator surface.
 *  - `researchConsult` (`lib/pascal/llm-research.ts`) — a custom tool's
 *    researched consult; an agent run, read-only, on a research scope.
 *
 * **A run is never silent.** The loop writes its tool frames to the caller's
 * `controller`, which is required: either the live stream the operator is
 * watching, or — for a run started from inside something else — an agent
 * run's (`openAgentRun`, `lib/agent-runs/registry.ts`), which also supplies
 * the `encoder` its log is read through.
 *
 * The caller owns everything surface-specific: the profile and key, the tool
 * slate (`buildTools`), the system prompt and the tool context. The per-turn
 * loop — tool-call detection (native or text-block), threading, the
 * `submit_final_response` completion, the stuck-loop guard and the forced
 * final turn — is `runToolLoopCore` (`./tool-loop-core.ts`), shared with the
 * console engine; this module adds the in-memory slate, its log lines, abort
 * reporting and the budget-exhaustion salvage (bug 47).
 *
 * Nothing is persisted. Tool side effects stand; per-iteration assistant/TOOL
 * messages live only in memory. The only durable trace is the LLM log rows
 * `streamMessage` writes, typed by `logType`.
 *
 * The streaming Brahma orchestrator (`orchestrator.service.ts`) is deliberately
 * NOT built on this: it persists every iteration and emits done/error events.
 *
 * @module services/agent-loop/one-shot-loop
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { LLMLogType } from '@/lib/schemas/llm-log.types'
import type { StreamController } from '@/lib/services/chat-message/tool-execution.service'
import type { ThreadedMessage } from '@/lib/services/chat-message/tool-call-threading'
import type { TextBlockEnabledToolOptions } from '@/lib/services/chat-message/pseudo-tool.service'
import {
  buildForceFinalMessage,
  type AgentInstructionKind,
} from '@/lib/services/chat-message/agent-mode-resolver.service'
// The research guards are the streaming console's too; one rule for both loops.
import { researchGuardFor } from '@/lib/services/console-engine/loop-guard'
// The per-turn loop itself is shared with the console engine.
import {
  appendAgentModeInstructions,
  buildLoopToolModeInstructions,
  resolveLoopUsesTextBlockTools,
  runToolLoopCore,
  MAX_DUPLICATE_TOOL_CALLS,
  type LoopUsage,
} from './tool-loop-core'
import { encodeFrame, type AgentResultPayload } from '@/lib/chat/stream-frames'
import { isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'

const logger = createServiceLogger('OneShotToolLoop')

/** Consecutive duplicate / stale tool iterations before forcing a final answer. */
export { MAX_DUPLICATE_TOOL_CALLS }

/** The `buildTools` result the loop consumes. */
export interface BuiltTools {
  tools: unknown[]
  modelSupportsNativeTools: boolean
  /** The profile's native web search, as `buildTools` resolved it for this surface. Absent reads as off. */
  useNativeWebSearch?: boolean
}

export type OneShotUsage = LoopUsage

/** The turn budget ran out, the model's output allowance did, or it wrote nothing. */
export type SalvageCause = 'budget' | 'output-limit' | 'empty'

export type OneShotLoopResult =
  | {
      ok: true
      answer: string
      toolsExecuted: number
      usage: OneShotUsage
      /** Model calls made, the forced final turn included. */
      turns: number
      /**
       * True when the model wrote no answer and `answer` is the salvage text
       * (an explanation plus the last tool result). A surface whose answer is
       * shown as written — a custom tool's researched consult, posted into a
       * scene — treats that as a failure rather than as the piece.
       */
      salvaged?: true
      /** Why there was no answer to give, on a salvaged one. */
      salvageCause?: SalvageCause
      /**
       * The provider never said why the answering reply stopped, though it
       * always does: `answer` may be missing its ending (#1107). Never set on a
       * salvaged answer, which is not the model's.
       */
      endedWithoutReason?: true
    }
  | { ok: false; detail: string }

/**
 * The `agentResult` frame that ends a successful one-shot run: the surface's
 * own payload, the model that produced it, what the loop spent, and whether
 * the answer may be missing its ending. Pass the whole loop result.
 */
export function encodeAgentResultEvent(
  encoder: TextEncoder,
  result: AgentResultPayload,
  connectionProfile: Pick<ConnectionProfile, 'provider' | 'modelName'>,
  loop: { toolsExecuted: number; usage: OneShotUsage; endedWithoutReason?: true },
): Uint8Array {
  if (loop.endedWithoutReason) {
    logger.debug('Agent result sent with a notice that it may be missing its ending', {
      provider: connectionProfile.provider,
      model: connectionProfile.modelName,
    })
  }
  return encodeFrame(encoder, {
    kind: 'agentResult',
    result,
    provider: connectionProfile.provider,
    modelName: connectionProfile.modelName,
    usage: loop.usage,
    toolsExecuted: loop.toolsExecuted,
    endedWithoutReason: loop.endedWithoutReason,
  })
}

/**
 * Whether this profile + slate runs text-block (pseudo) tools rather than
 * native ones. `simple-json` downgrades to text-block: the one-shot loop does
 * not implement the simple-json continuation.
 */
export function resolveOneShotUsesTextBlockTools(
  connectionProfile: ConnectionProfile,
  built: BuiltTools,
): boolean {
  return resolveLoopUsesTextBlockTools(connectionProfile, built.modelSupportsNativeTools)
}

/**
 * Compose the tool-instruction block for a one-shot system prompt: native or
 * text-block instructions (when any tools were built), then the agent-mode
 * instructions for the turn budget.
 */
export function buildOneShotToolInstructions(opts: {
  connectionProfile: ConnectionProfile
  built: BuiltTools
  textBlockOptions: TextBlockEnabledToolOptions
  maxAgentTurns: number
  /** Which agent-mode instructions the model hears. Defaults to `'research'`. */
  agentKind?: AgentInstructionKind
}): string {
  const { connectionProfile, built, textBlockOptions, maxAgentTurns } = opts
  const agentKind = opts.agentKind ?? 'research'
  const useTextBlockTools = resolveOneShotUsesTextBlockTools(connectionProfile, built)

  const toolInstructions = buildLoopToolModeInstructions({
    useTextBlockTools,
    toolCount: built.tools.length,
    textBlockOptions: () => textBlockOptions,
  })
  return appendAgentModeInstructions(toolInstructions, maxAgentTurns, agentKind)
}

export interface RunOneShotToolLoopOptions {
  repos: ReturnType<typeof getRepositories>
  userId: string
  /**
   * The chat the run's model calls are logged and accounted to; null when no
   * chat is behind the run. Never a made-up id: accounting would add tokens and
   * cost to a chat that does not exist (#1129). The tools' id, which may be
   * made up, is `toolContext.chatId`; it also correlates the run's log lines.
   */
  chatId: string | null
  connectionProfile: ConnectionProfile
  apiKey: string
  systemPrompt: string
  userMessage: string
  tools: BuiltTools
  toolContext: ToolExecutionContext
  maxAgentTurns: number
  /**
   * Where tool events stream: the surface's live stream, or an agent run's
   * controller (`openAgentRun`) for a run with no stream of its own. Required —
   * a loop nobody can watch is not offered.
   */
  controller: StreamController
  /**
   * The encoder tool frames are written with. Omitted → a plain one. An agent
   * run passes its own, through which its log is read.
   */
  encoder?: TextEncoder
  /** Checked between turns, while streaming and before each tool call; an abort ends the loop. */
  signal?: AbortSignal
  /** LLM log row type. Defaults to `CHAT_MESSAGE`. */
  logType?: LLMLogType
  /** Status-event attribution for `processToolCalls`. */
  statusContext?: { characterName: string; characterId: string }
  /** Cumulative reasoning text for the current turn (replace, don't append). */
  onReasoning?: (reasoning: string) => void
  /** A short label for log lines (e.g. `Brahma one-shot`). */
  logLabel?: string
  /**
   * Which forced-final wording the model hears, and — for the research kit's
   * kinds (`inquiry`, `drafting`, `writing`) — whether the research loop
   * guards run. Defaults to `'research'`. Pass the same kind given to
   * `buildOneShotToolInstructions`.
   */
  agentKind?: AgentInstructionKind
}

/**
 * Run the loop. Never throws for model-side failures: returns
 * `{ ok: false, detail }`. An abort returns `{ ok: false, detail: 'aborted' }`.
 */
export async function runOneShotToolLoop(opts: RunOneShotToolLoopOptions): Promise<OneShotLoopResult> {
  const {
    userId,
    chatId,
    connectionProfile,
    apiKey,
    systemPrompt,
    userMessage,
    tools: built,
    toolContext,
    maxAgentTurns,
    signal,
    logType,
    statusContext,
    onReasoning,
    logLabel = 'One-shot loop',
  } = opts
  const agentKind: AgentInstructionKind = opts.agentKind ?? 'research'
  // Names the run in the log whether or not it has a chat.
  const runId = toolContext.chatId
  // The research kit's soft guards: each adds a message, none ends the run.
  const researchGuard = researchGuardFor(agentKind, { maxAgentTurns, surface: logLabel })

  const useTextBlockTools = resolveOneShotUsesTextBlockTools(connectionProfile, built)

  const conversationMessages: ThreadedMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userMessage },
  ]

  logger.debug(`${logLabel}: starting`, {
    chatId,
    runId,
    provider: connectionProfile.provider,
    model: connectionProfile.modelName,
    toolCount: built.tools.length,
    useTextBlockTools,
    useNativeWebSearch: built.useNativeWebSearch ?? false,
    maxAgentTurns,
    logType: logType ?? 'CHAT_MESSAGE',
    agentKind,
    researchGuards: !!researchGuard,
  })

  const finishNow = researchGuard
    ? buildForceFinalMessage(agentKind)
    : 'You already have what you need — do NOT call any more tools. Please call the submit_final_response tool NOW with your answer based on the data you already received.'

  const loop = await runToolLoopCore({
    messages: conversationMessages,
    connectionProfile,
    apiKey,
    userId,
    chatId,
    runId,
    logType,
    tools: built.tools,
    modelSupportsNativeTools: built.modelSupportsNativeTools,
    useTextBlockTools,
    useNativeWebSearch: built.useNativeWebSearch ?? false,
    maxAgentTurns,
    agentKind,
    researchGuard,
    stuckNudge: `You have already gathered this data (a repeated call or repeated identical results). ${finishNow}`,
    toolContext: () => toolContext,
    controller: opts.controller,
    // Tool events go out as stream frames (`lib/chat/stream-frames.ts`).
    encoder: opts.encoder ?? new TextEncoder(),
    statusContext,
    signal,
    logLabel,
    hooks: {
      // Reasoning is request-local continuation state; surfaced only via the
      // caller's callback, never re-fed as prose.
      onReasoning,
      onStuck: ({ turn, duplicateCount, staleIterations }) => {
        logger.warn(`${logLabel} stuck in tool-call loop, forcing final response`, {
          chatId,
          runId,
          turn,
          duplicateCount,
          staleIterations,
        })
      },
      beforeToolStep: ({ turn, toolCalls }) => {
        logger.debug(`${logLabel}: tool turn`, {
          chatId,
          runId,
          turn,
          tools: toolCalls.map((tc) => tc.name),
        })
      },
    },
  })

  if (loop.kind === 'aborted') {
    logger.debug(
      loop.phase === 'between-turns' ? `${logLabel}: aborted between turns` : `${logLabel}: aborted mid-stream`,
      { chatId, runId, turn: loop.turns },
    )
    return { ok: false, detail: 'aborted' }
  }

  const { turns: agentTurnCount, toolsExecuted, usage, lastToolResultText } = loop
  const lastFinishReason = loop.finishReason
  const fullResponse = loop.response

  let finalAnswer = fullResponse.trim()
  let salvageCause: SalvageCause | undefined

  // Budget-exhaustion salvage (bug 47). The forced final turn runs no tools, so
  // a model that answers it with another native tool call instead of
  // `submit_final_response` leaves `fullResponse` empty. Rather than report a
  // bare failure after spending real budget, synthesise an explanatory answer
  // from the last tool result. With no tool data there is nothing to return.
  // Name the real cause: a run that stopped early with an empty answer did
  // not exhaust its budget, and one cut off at the output-token limit says so.
  if (!finalAnswer && lastToolResultText) {
    const onBudget = agentTurnCount >= maxAgentTurns
    salvageCause = onBudget ? 'budget' : isTruncatedFinishReason(lastFinishReason) ? 'output-limit' : 'empty'
    const why = onBudget
      ? `I reached my ${maxAgentTurns}-turn budget before I could compose a final answer.`
      : salvageCause === 'output-limit'
        ? `The model ran out of output tokens (the connection profile's maximum) before it wrote an answer, after ${agentTurnCount} of ${maxAgentTurns} turns. Raise the profile's max tokens, or choose another model.`
        : `The model stopped without writing an answer, after ${agentTurnCount} of ${maxAgentTurns} turns.`
    finalAnswer = `${why}\n\nHere is what I gathered before I stopped:\n\n${lastToolResultText}`
    logger.warn(
      onBudget
        ? `${logLabel} exhausted its turn budget without a final response`
        : `${logLabel} ended with an empty answer before its turn budget`,
      { chatId, runId, maxAgentTurns, turns: agentTurnCount, finishReason: lastFinishReason, salvageCause },
    )
  }

  if (!finalAnswer) {
    logger.debug(`${logLabel} produced an empty answer`, { chatId, runId, turns: agentTurnCount })
    return { ok: false, detail: 'empty response' }
  }

  const endedWithoutReason = !salvageCause && loop.endedWithoutReason
  logger.debug(`${logLabel}: finished`, {
    chatId,
    runId,
    turns: agentTurnCount,
    toolsExecuted,
    answerLength: finalAnswer.length,
    endedWithoutReason,
    guardsFired: researchGuard?.history ?? [],
  })
  return {
    ok: true,
    answer: finalAnswer,
    toolsExecuted,
    usage,
    turns: agentTurnCount,
    ...(salvageCause ? { salvaged: true as const, salvageCause } : {}),
    ...(endedWithoutReason ? { endedWithoutReason: true as const } : {}),
  }
}
