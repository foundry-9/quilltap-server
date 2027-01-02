/**
 * Shared execution pipeline for cheap LLM tasks.
 */

import { createLLMProvider } from '@/lib/llm'
import { computeHardInputLimit } from '@/lib/llm/model-context-data'
import { ensureOllamaWindow } from '@/lib/llm/ollama-window'
import { estimateInputTokens, resolveLearnedContextWindow } from '@/lib/llm/output-ceiling'
import { recordWindowSkip } from '@/lib/llm/window-skips'
import { withReasoningHeadroom } from '@/lib/llm/reasoning-headroom'
import type { LLMMessage, LLMParams, LLMResponse } from '@/lib/llm/base'
import { buildCharacterCacheKey } from '@/lib/llm/cache-key'
import { collectLLMStream } from '@/lib/llm/collect-stream'
import { LLMStreamStalledError } from '@/lib/llm/stream-watchdog'
import { selectionFromProfile, type CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { resolveCheapLLMApiKey } from '@/lib/services/api-key.service'
import { NoUsableKeyError } from '@/lib/llm/errors'
import { getErrorMessage } from '@/lib/error-utils'
import { logger } from '@/lib/logger'
import { withTimeout } from '@/lib/promise-timeout'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import type { LLMLogType } from '@/lib/schemas/llm-log.types'
import type { AnswerNotes, CheapLLMTaskResult, UncensoredFallbackOptions } from './types'
import { classifyFallbackTrigger } from '@/lib/llm/fallback'
import { buildCheapFallbackSelections } from './fallback'
import { trackActivity } from '@/lib/background-jobs/activity-registry'
import type { ActivityKind } from '@/lib/background-jobs/activity-kinds'
import { classifyRefusal, type RefusalVerdict } from '@/lib/services/dangerous-content/refusal'
import { recordModerationRefusal } from '@/lib/services/dangerous-content/refusal-ledger'
import { untilRunStopped } from '@/lib/process/stoppable-runs'

/**
 * Internal type for provider response
 */
interface ProviderResponse {
  content: string
  /** The provider's stated stop reason, when it gave one. */
  finishReason?: string | null
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
}

/**
 * Wall-clock budget for a single cheap-LLM attempt against a remote provider.
 *
 * Cheap tasks are small — a few hundred completion tokens — and several of them
 * (the memory recap in particular) are awaited *inline* on a user-visible turn.
 * Provider SDKs default to a 10-minute request timeout, so a provider that
 * accepts the connection and then never answers wedges the whole turn behind it
 * with no log output. This budget abandons the attempt instead: the task fails
 * soft, its caller drops the optional content, and the turn moves on.
 *
 * **Set from the observed distribution, not from a round number** (bug 107).
 * The old 45s — a 40s provider budget after headroom — looked generous until
 * the `[CheapLLM] Task failed` counter made the losses visible. Across 1,971
 * completed non-compression calls on a live instance, not one had ever taken
 * more than 40,000 ms, and three separate task types peaked within 600 ms of
 * the wall: `MEMORY_EXTRACTION` at 39,936, `ANSWER_CONFIRMATION` at 39,789,
 * `SCENE_STATE_TRACKING` at 39,461. That is not a distribution, it is a
 * censored one — the maxima were the budget, not the work, and 61 of the 81
 * losses in the counter's first 60 hours landed under this tier.
 *
 * The true tail is therefore unknown, so this is deliberately set well clear
 * of it rather than just past the old wall: the point is to stop cutting the
 * curve so the histogram can be re-read honestly. It stays a real ceiling —
 * a provider that accepts and never answers is still abandoned, just not one
 * that is merely slow.
 *
 * On a background attempt this is now the wait for the *first chunk* of a
 * stream, not for the whole answer (see `attemptBudgetFor`).
 */
export const CHEAP_LLM_TASK_TIMEOUT_MS = 90_000

/**
 * The same tier's budget when a human is waiting on the call.
 *
 * A handful of cheap tasks are awaited *inline* while a turn is being
 * assembled — the memory recap, the two memory compressions, the
 * cache-miss context compression — and there the budget is not protecting the
 * work, it is protecting the person watching "Recalling…". All of them produce
 * optional context: losing one costs the character some remembered flavour,
 * not the turn. So the generous background ceiling above would be spent in
 * exactly the place it should not be, and these keep the old 45s instead.
 *
 * This is the same asymmetry the compression override draws, generalised: the
 * ceiling should follow *who is waiting*, not only *which task it is*.
 */
export const CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS = 45_000

/**
 * Longer budget for local providers (Ollama and friends), where a cold model
 * load or a CPU-bound machine can legitimately take far longer than a remote
 * API would. A local endpoint that is merely slow is still working.
 */
export const CHEAP_LLM_TASK_TIMEOUT_LOCAL_MS = 180_000

/**
 * How far inside the caller's deadline the provider's own budget sits.
 *
 * The provider should give up first so the failure arrives as an ordinary
 * provider error with the socket closed, rather than as our deadline firing
 * while an orphaned request runs on.
 */
const PROVIDER_BUDGET_HEADROOM_MS = 5_000

/**
 * Whether a human is waiting on this call.
 *
 * The two are budgeted differently on purpose (bug 107). Almost every cheap
 * task runs off the turn's critical path, where a generous ceiling costs
 * nothing but a slow background pass — and a stingy one permanently loses the
 * work, because there is no downstream retry. Compression is the exception:
 * it is pre-computed when a cached result is available and falls back to a
 * *synchronous inline* call when it isn't, and there the whole budget is
 * latency the operator sits through. One number cannot serve both.
 *
 * Callers that don't say default to `background`, which is what the great
 * majority of them are. Only the inline compression path declares `interactive`.
 */
export type CheapLLMLatencyClass = 'background' | 'interactive'

/**
 * Options bag for the trailing, rarely-set knobs on a cheap-LLM task.
 * Positional parameters ran out long ago; anything new goes here.
 */
export interface CheapLLMTaskOptions {
  /** Whether a human is waiting on this call. Defaults to `background`. */
  latency?: CheapLLMLatencyClass
  /**
   * Sampling temperature to ask for. Defaults to
   * {@link DEFAULT_CHEAP_LLM_TEMPERATURE}, which suits extraction and
   * summarisation; a task whose answer *should* vary between calls (the green
   * room's outfit pick) asks for more. A profile that rejects a custom
   * temperature still falls back to the provider default.
   */
  temperature?: number
}

/** The temperature cheap tasks run at unless they ask otherwise. */
export const DEFAULT_CHEAP_LLM_TEMPERATURE = 0.3

/**
 * Per-task deadline overrides, keyed by the granular task type, then by
 * whether anyone is waiting.
 *
 * The default budget suits a cheap task whose prompt is a slice of a turn.
 * Compression is not that shape: it carries the whole conversation history, so
 * it is structurally the largest prompt any cheap task sends and it sits at the
 * slow end of the distribution as a matter of course, not as a stall.
 *
 * The numbers come from the measured curve rather than from round figures.
 * Over 256 `CONTEXT_COMPRESSION` calls on a live instance: p50 24.3s, p95
 * 49.6s, **p99 61.1s, max 67,733 ms** — against a 70s ceiling. A budget set
 * below its own task's p99 converts slow-but-healthy calls into permanent
 * losses at exactly the rate the tail crosses it, which is what the 20
 * `compress-conversation-history` failures in the counter's first 60 hours
 * were.
 *
 * `background` therefore clears that p99 with room to spare. `interactive`
 * keeps the old 75s, because there the ceiling is not protecting the work, it
 * is protecting the person watching an empty composer — and an uncompressed
 * history still produces a turn.
 */
const CHEAP_LLM_TASK_TIMEOUT_OVERRIDES_MS: Record<string, Record<CheapLLMLatencyClass, number>> = {
  'compress-conversation-history': { background: 120_000, interactive: 75_000 },
  'compress-system-prompt': { background: 120_000, interactive: 75_000 },
  'compress-memories': { background: 120_000, interactive: 75_000 },
}

/**
 * The deadline for one attempt. Local providers keep their own (larger) budget
 * regardless of task — a cold model load dwarfs any per-task difference.
 */
export function deadlineFor(
  selection: CheapLLMSelection,
  taskType?: string,
  latency: CheapLLMLatencyClass = 'background'
): number {
  if (selection.isLocal) return CHEAP_LLM_TASK_TIMEOUT_LOCAL_MS
  const override = CHEAP_LLM_TASK_TIMEOUT_OVERRIDES_MS[taskType ?? '']
  if (override) return override[latency]
  return latency === 'interactive'
    ? CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS
    : CHEAP_LLM_TASK_TIMEOUT_MS
}

/**
 * The most one background attempt may run while its provider keeps sending.
 *
 * A background attempt is read as a stream and judged by silence, not by total
 * time ({@link attemptBudgetFor}). This is the stop for a stream that never
 * goes quiet and never ends: far past any real answer, and reached only by a
 * provider that is misbehaving.
 */
export const CHEAP_LLM_STREAM_CEILING_MS = 600_000

/**
 * How long a background attempt's stream may go quiet once it has started.
 * A model that is thinking sends reasoning chunks, so a real gap is short.
 */
export const CHEAP_LLM_STREAM_IDLE_TIMEOUT_MS = 60_000

/** How one attempt is bounded. */
export interface CheapLLMAttemptBudget {
  /** When we stop waiting on the attempt, whatever it is doing. */
  deadlineMs: number
  /** The budget handed to the provider as `requestTimeoutMs`. */
  providerBudgetMs: number
  /** Set when the attempt is read as a stream: the stall budgets it is held to. */
  stream?: { firstChunkTimeoutMs: number; idleTimeoutMs: number }
}

/**
 * How one attempt is bounded, by who is waiting.
 *
 * **Interactive:** one wall-clock deadline ({@link deadlineFor}) and a plain
 * request. A person is waiting, so total time is the thing to bound.
 *
 * **Background:** a stream under the stall watchdog. `deadlineFor` is the wait
 * for the first chunk, {@link CHEAP_LLM_STREAM_IDLE_TIMEOUT_MS} the longest gap
 * after it, {@link CHEAP_LLM_STREAM_CEILING_MS} the total. A wall-clock budget
 * cut off long answers that were still arriving: a fold pass over a large cast
 * on a model that reasons first ran past 85 seconds while sending tokens the
 * whole time, timed out the same way on every retry and stand-in, and failed
 * its job. The provider is handed the ceiling, not the first-chunk wait,
 * because some providers hold a stream's whole body to `requestTimeoutMs`.
 */
export function attemptBudgetFor(
  selection: CheapLLMSelection,
  taskType?: string,
  latency: CheapLLMLatencyClass = 'background'
): CheapLLMAttemptBudget {
  const deadlineMs = deadlineFor(selection, taskType, latency)
  if (latency === 'interactive') {
    return { deadlineMs, providerBudgetMs: deadlineMs - PROVIDER_BUDGET_HEADROOM_MS }
  }
  return {
    deadlineMs: CHEAP_LLM_STREAM_CEILING_MS + PROVIDER_BUDGET_HEADROOM_MS,
    providerBudgetMs: CHEAP_LLM_STREAM_CEILING_MS,
    stream: { firstChunkTimeoutMs: deadlineMs, idleTimeoutMs: CHEAP_LLM_STREAM_IDLE_TIMEOUT_MS },
  }
}

/**
 * Did this attempt end because nobody answered in time?
 *
 * Two shapes mean the same thing and must be told apart from "the provider
 * said no": our own deadline firing, and the provider abandoning the socket on
 * the budget we handed it. The second is by far the more common — the
 * `withDeadline` backstop fired zero times across the whole window that
 * produced bug 107, because `requestTimeoutMs` always gives up first, by
 * design. Both are transient and worth one more attempt; a refusal, a parse
 * failure or a bad key is neither.
 */
export function isTimeoutFailure(error: unknown): boolean {
  if (error instanceof CheapLLMTimeoutError || error instanceof LLMStreamStalledError) return true
  const name = error instanceof Error ? error.name : ''
  if (
    name === 'CheapLLMTimeoutError' ||
    name === 'LLMStreamStalledError' ||
    name === 'AbortError' ||
    name === 'TimeoutError'
  ) return true
  return /timed?\s?out|timeout|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(getErrorMessage(error, ''))
}

/**
 * Error thrown when a cheap-LLM attempt exceeds its deadline. Distinct from a
 * provider error so callers (and the logs) can tell "the provider never
 * answered" apart from "the provider said no".
 */
export class CheapLLMTimeoutError extends Error {
  constructor(public readonly timeoutMs: number, taskType?: string) {
    super(`Cheap LLM task${taskType ? ` (${taskType})` : ''} exceeded its ${timeoutMs}ms budget`)
    this.name = 'CheapLLMTimeoutError'
  }
}

/**
 * Did this attempt run its whole budget while the provider was still answering?
 *
 * That is our own deadline: the stream ceiling on a background attempt. The
 * same request on the same route would run just as long, so it is not sent
 * again. A provider that went silent is a different failure (a stall, or the
 * provider giving up on its budget) and is worth a fresh socket.
 */
export function ranOutWhileAnswering(error: unknown): boolean {
  return error instanceof CheapLLMTimeoutError || (error instanceof Error && error.name === 'CheapLLMTimeoutError')
}

/** What one provider call came back with, whichever way it was read. */
type ProviderAnswer = Pick<LLMResponse, 'content' | 'finishReason'> & Partial<Pick<LLMResponse, 'usage' | 'cacheUsage'>>

/**
 * Bounds a cheap-LLM attempt by its deadline, and says so in the log when it
 * fires — a stall used to be completely silent, which is what made the original
 * incident so hard to see.
 *
 * The abandoned request is left to finish on its own; the provider SDK owns its
 * socket and gives up on its own schedule. We only stop *waiting* on it, which
 * is the part that blocks the turn.
 */
async function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  taskType: string | undefined,
  context: Record<string, unknown>
): Promise<T> {
  const startedAt = Date.now()

  // The abandoned attempt must not surface as an unhandled rejection when it
  // eventually fails on its own, long after we stopped listening.
  void work.catch(() => {})

  try {
    return await withTimeout(work, timeoutMs, () => new CheapLLMTimeoutError(timeoutMs, taskType))
  } catch (error) {
    if (error instanceof CheapLLMTimeoutError) {
      logger.warn('[CheapLLM] Abandoned a stalled provider call', {
        ...context,
        taskType,
        timeoutMs,
        elapsed: Date.now() - startedAt,
      })
    }
    throw error
  }
}

/**
 * Session-level cache for profiles that don't support custom temperature
 */
const profilesWithoutCustomTemp = new Set<string>()

/**
 * Maps a cheap LLM task type to an LLM log type for logging
 */
/**
 * Map a cheap-LLM task type onto the `llm_logs.type` it is filed under.
 *
 * A CLOSED allowlist: an unmapped task type falls through to SUMMARIZATION and
 * becomes indistinguishable from a chat summary in the Wire Records and the
 * LLM inspector. Add a row here whenever you add a task type worth telling
 * apart. Exported for testing.
 */
export function mapTaskTypeToLogType(taskType?: string): LLMLogType {
  const mapping: Record<string, LLMLogType> = {
    'memory-extraction-self': 'MEMORY_EXTRACTION',
    'memory-extraction-other': 'MEMORY_EXTRACTION',
    'batch-memory-extraction': 'MEMORY_EXTRACTION',
    'memory-keyword-extraction': 'MEMORY_EXTRACTION',
    'memory-consolidation': 'MEMORY_EXTRACTION',
    'memory-staleness-review': 'MEMORY_EXTRACTION',
    'title-chat': 'TITLE_GENERATION',
    'title-from-summary': 'TITLE_GENERATION',
    'consider-title-update': 'TITLE_GENERATION',
    'compress-conversation-history': 'CONTEXT_COMPRESSION',
    'compress-system-prompt': 'CONTEXT_COMPRESSION',
    'compress-memories': 'CONTEXT_COMPRESSION',
    'summarize-chat': 'SUMMARIZATION',
    'update-context-summary': 'SUMMARIZATION',
    'fold-chat-summary': 'SUMMARIZATION',
    'memory-recap-summarization': 'SUMMARIZATION',
    'derive-scene-context': 'SUMMARIZATION',
    'outfit-selection': 'SUMMARIZATION',
    'inventory-selection': 'SUMMARIZATION',
    'craft-image-prompt': 'IMAGE_PROMPT_CRAFTING',
    'craft-story-background-prompt': 'IMAGE_PROMPT_CRAFTING',
    'optimize-wardrobe-image-prompts': 'IMAGE_PROMPT_CRAFTING',
    'describe-attachment': 'IMAGE_DESCRIPTION',
    'resolve-character-appearances': 'APPEARANCE_RESOLUTION',
    'sanitize-appearance': 'APPEARANCE_RESOLUTION',
    'scene-state-tracking': 'SCENE_STATE_TRACKING',
    'history-sweep-draft': 'HISTORY',
    'history-standing-proposal': 'HISTORY',
    'scene-close-draft': 'HISTORY',
    'answer-confirmation': 'ANSWER_CONFIRMATION',
    'answer-reaffirmation': 'ANSWER_CONFIRMATION',
    'custom-tool-consult': 'CUSTOM_TOOL_CONSULT',
    // Both "say it in the character's own voice" rehearsals. Unmapped, these
    // fell through to the SUMMARIZATION default and were indistinguishable
    // from a chat summary in the Wire Records and the LLM inspector.
    'announcement-rewrite': 'VOICE_REWRITE',
    'impersonation-voice-rewrite': 'VOICE_REWRITE',
  }
  return mapping[taskType || ''] || 'SUMMARIZATION'
}

/**
 * Sends messages to a cheap LLM provider with temperature handling and logging
 * Extracted from executeCheapLLMTask to avoid tripling the code for each temperature path
 */
async function sendToProvider(
  selection: CheapLLMSelection,
  messages: LLMMessage[],
  userId: string,
  taskType?: string,
  chatId?: string,
  messageId?: string,
  maxTokens?: number,
  characterId?: string,
  latency: CheapLLMLatencyClass = 'background',
  requestedTemperature: number = DEFAULT_CHEAP_LLM_TEMPERATURE
): Promise<ProviderResponse> {
  const key = await resolveCheapLLMApiKey(selection)
  if (!key.ok) throw new NoUsableKeyError(key.message)
  const { apiKey } = key

  const provider = await createLLMProvider(
    selection.provider,
    selection.baseUrl
  )

  // A prompt larger than the model's window is not sent (#770): a lenient
  // local server would cut the front off it, instructions first, and answer
  // from what was left. The window is the one the selection states (Max
  // Context, or for Ollama the window it is loaded with); failing that, the
  // one the provider's live catalog gives for the model (#772). A table's
  // guess is never grounds to refuse background work.
  let contextWindow = selection.contextWindow
  let windowSource: 'profile' | 'ollama-server' | 'live-catalog' = 'profile'
  // An Ollama server is asked what it loads the model with, as the provider
  // door is about to ask: this process may be the job child, which begins with
  // nothing learned.
  if (!contextWindow && selection.provider === 'OLLAMA') {
    contextWindow = (await ensureOllamaWindow(selection.baseUrl, selection.modelName))?.window
    if (contextWindow) windowSource = 'ollama-server'
  }
  if (!contextWindow) {
    const learned = await resolveLearnedContextWindow(selection.provider, selection.modelName, apiKey, selection.baseUrl)
    if (learned) {
      contextWindow = learned
      windowSource = 'live-catalog'
    }
    logger.debug('[CheapLLM] Selection states no context window; asked the live catalog', {
      taskType,
      provider: selection.provider,
      model: selection.modelName,
      learned,
    })
  }
  if (contextWindow) {
    const estimatedInputTokens = estimateInputTokens({ messages, model: selection.modelName })
    const hardInputLimit = computeHardInputLimit(contextWindow)
    if (estimatedInputTokens > hardInputLimit) {
      logger.warn('[CheapLLM] Task prompt does not fit the model context window; not sent', {
        taskType,
        chatId,
        characterId,
        provider: selection.provider,
        model: selection.modelName,
        connectionProfileId: selection.connectionProfileId ?? null,
        estimatedInputTokens,
        hardInputLimit,
        contextWindow,
        windowSource,
      })
      // Collected by whoever ran the work, and told to the operator once.
      recordWindowSkip({
        chatId,
        taskType: taskType ?? null,
        provider: selection.provider,
        modelName: selection.modelName,
        connectionProfileId: selection.connectionProfileId ?? null,
        estimatedInputTokens,
        contextWindow,
      })
      const error = new Error(
        `The ${taskType ?? 'background'} prompt (about ${estimatedInputTokens} tokens) does not fit ${selection.modelName}'s context window (${contextWindow} tokens), so it was not sent.`
      )
      error.name = 'ContextWindowExceededError'
      throw error
    }
  }

  const profileKey = `${selection.provider}:${selection.modelName}`
  // Headroom so a model that thinks by default still has room to answer —
  // capped at the profile's output ceiling, so a caller already asking for the
  // whole budget is not pushed past what the provider accepts.
  const effectiveMaxTokens = withReasoningHeadroom(
    Math.max(maxTokens ?? 2048, 2048),
    selection.maxOutputTokens,
  )
  logger.debug('[CheapLLM] Resolved output budget', {
    taskType,
    provider: selection.provider,
    model: selection.modelName,
    requestedMaxTokens: maxTokens ?? null,
    profileCeiling: selection.maxOutputTokens ?? null,
    effectiveMaxTokens,
  })

  // `durationMs` is the wall-clock of the provider call this row describes.
  // This shared path covers MEMORY_EXTRACTION, TITLE_GENERATION, SUMMARIZATION,
  // CONTEXT_COMPRESSION, SCENE_STATE_TRACKING and IMAGE_PROMPT_CRAFTING — a
  // large share of all llm_logs rows — so leaving it null used to hollow out
  // every latency average the Almanack draws.
  //
  // A call that throws is recorded too (with its error), so a refusal, a
  // timeout or an unsupported-temperature rejection shows in the Inspector
  // beside the retry that followed it.
  const logCall = (
    outcome: { response: ProviderAnswer } | { error: unknown },
    temperature: number | undefined,
    durationMs: number
  ) => {
    const response = 'response' in outcome ? outcome.response : null
    logLLMCall({
      userId,
      type: mapTaskTypeToLogType(taskType),
      chatId,
      messageId,
      characterId,
      provider: selection.provider,
      modelName: selection.modelName,
      connectionProfileId: selection.connectionProfileId ?? null,
      request: {
        messages: messages.map(m => ({ role: m.role, content: m.content })),
        ...(temperature !== undefined ? { temperature } : {}),
        maxTokens: effectiveMaxTokens,
      },
      response: response
        ? { content: response.content, finishReason: response.finishReason ?? null }
        : { content: '', error: getErrorMessage('error' in outcome ? outcome.error : undefined, 'Unknown error') },
      usage: response?.usage,
      cacheUsage: response?.cacheUsage,
      durationMs,
    }).catch(err => {
      logger.warn('Failed to log cheap LLM call', {
        error: getErrorMessage(err)
      })
    })
  }

  // Cheap LLM tasks use strictMaxTokens to prevent providers from applying
  // model-specific minimums (e.g. reasoning model floors) that would cause
  // unnecessary verbosity and latency for background tasks
  const strictMaxTokens = true
  const cacheKey = buildCharacterCacheKey(characterId)

  const budget = attemptBudgetFor(selection, taskType, latency)

  const baseParams: LLMParams = {
    messages,
    model: selection.modelName,
    maxTokens: effectiveMaxTokens,
    strictMaxTokens,
    cacheKey,
    profileParameters: selection.profileParameters,
    // Give the provider a hard budget of its own, slightly inside the caller's
    // deadline, so a stalled request is aborted at the socket rather than left
    // running while we walk away from it. `withDeadline` remains the backstop
    // for providers that ignore this.
    requestTimeoutMs: budget.providerBudgetMs,
  }

  // Background attempts are read as a stream, so a long answer that is still
  // arriving is not mistaken for a stall (see `attemptBudgetFor`).
  const stream = budget.stream
  const call = (params: LLMParams): Promise<ProviderAnswer> =>
    stream
      ? untilRunStopped(() => collectLLMStream(provider.streamMessage(params, apiKey), {
          budget: { ...stream, ceilingMs: CHEAP_LLM_STREAM_CEILING_MS },
          label: 'CheapLLM',
          watchdogContext: 'cheap-llm',
          provider: selection.provider,
          model: selection.modelName,
          logContext: { taskType, chatId, characterId },
          onCeiling: (ceilingMs) => new CheapLLMTimeoutError(ceilingMs, taskType),
        }))
      : provider.sendMessage(params, apiKey)

  const send = async (temperature: number | undefined): Promise<ProviderResponse> => {
    const startedAt = Date.now()
    try {
      const response = await call(temperature !== undefined ? { ...baseParams, temperature } : baseParams)
      logCall({ response }, temperature, Date.now() - startedAt)
      return { content: response.content, usage: response.usage, finishReason: response.finishReason }
    } catch (error) {
      logCall({ error }, temperature, Date.now() - startedAt)
      throw error
    }
  }

  // Check if we already know this profile doesn't support custom temperature
  if (profilesWithoutCustomTemp.has(profileKey)) {
    return send(undefined)
  }

  // Try with the task's temperature (low by default, for consistent outputs)
  try {
    return await send(requestedTemperature)
  } catch (error) {
    // If temperature is not supported, cache it and retry with default temperature
    const errorMessage = getErrorMessage(error, '')
    if (errorMessage.includes('temperature') || errorMessage.includes('does not support')) {
      profilesWithoutCustomTemp.add(profileKey)
      return send(undefined)
    }
    throw error
  }
}

/**
 * Checks if an uncensored fallback should be attempted for an empty response
 * Returns a CheapLLMSelection for the uncensored provider, or null if fallback should not be attempted
 */
function shouldAttemptUncensoredFallback(
  responseContent: string,
  currentSelection: CheapLLMSelection,
  uncensoredFallback?: UncensoredFallbackOptions
): CheapLLMSelection | null {
  // No fallback if response is not empty
  if (responseContent.trim() !== '') return null

  // No fallback options provided
  if (!uncensoredFallback) return null

  const { conciergePolicy, availableProfiles } = uncensoredFallback

  // Only attempt when the Concierge policy allows a refusal to fail over
  if (!conciergePolicy.failoverAllowed) return null

  // Need an uncensored text profile configured
  if (!conciergePolicy.desk.textProfileId) return null

  // Check if current profile is already dangerous-compatible
  // For dangerous chats, allow uncensored→uncensored fallback on empty (the configured
  // fallback provider may be more reliable than the current one)
  const currentProfile = availableProfiles.find(p => p.id === currentSelection.connectionProfileId)
  if (currentProfile?.isDangerousCompatible && !uncensoredFallback?.isDangerousChat) return null

  // Find the uncensored profile
  const uncensoredProfile = availableProfiles.find(p => p.id === conciergePolicy.desk.textProfileId)
  if (!uncensoredProfile) return null

  // Build a CheapLLMSelection for the uncensored profile
  return selectionFromProfile(uncensoredProfile)
}

/**
 * Which toolbar chip each cheap-LLM task lights.
 *
 * Every cheap-LLM task funnels through {@link executeCheapLLMTask}, so this is
 * the one place that has to know. A task type absent from the map falls back to
 * "summary" rather than going uncounted — a chip that is slightly generous is
 * better than a chip that quietly lies.
 */
const TASK_TYPE_ACTIVITY: Record<string, ActivityKind> = {
  // Image pipelines — prompt crafting and appearance work is part of the image
  // the user is waiting on, so it belongs inside the same span.
  'craft-image-prompt': 'image',
  'craft-story-background-prompt': 'image',
  'optimize-wardrobe-image-prompts': 'image',
  'derive-scene-context': 'image',
  'resolve-character-appearances': 'image',
  'sanitize-appearance': 'image',
  'describe-attachment': 'image',
  'outfit-selection': 'image',
  'inventory-selection': 'image',

  // the Commonplace Book
  'memory-extraction-self': 'memory',
  'memory-extraction-other': 'memory',
  'batch-memory-extraction': 'memory',
  'fold-episode-extraction': 'memory',
  'memory-keyword-extraction': 'memory',
  'memory-consolidation': 'memory',
  'memory-staleness-review': 'memory',
  'memory-recap-summarization': 'memory',

  // Summarization and post-turn processing
  'fold-chat-summary': 'summary',
  'summarize-chat': 'summary',
  'update-context-summary': 'summary',
  'consider-title-update': 'summary',
  'consider-help-chat-title-update': 'summary',
  'scene-state-tracking': 'summary',
  'history-sweep-draft': 'summary',
  'history-standing-proposal': 'summary',
  'scene-close-draft': 'summary',
  'compress-conversation-history': 'summary',
  'compress-memories': 'summary',
  'compress-system-prompt': 'summary',
}

function activityKindForTask(taskType?: string): ActivityKind {
  return (taskType && TASK_TYPE_ACTIVITY[taskType]) || 'summary'
}

/**
 * Executes a cheap LLM task with the given messages
 *
 * Registers the call with the activity registry for its whole duration, so a
 * cheap-LLM task lights its chip whether it was queued as a job or run inline
 * in a request. Re-entrant by kind: a task running inside a job of the same
 * kind collapses into that job's count instead of doubling it.
 */
export async function executeCheapLLMTask<T>(
  selection: CheapLLMSelection,
  messages: LLMMessage[],
  userId: string,
  parseResponse: (content: string, notes?: AnswerNotes) => T,
  taskType?: string,
  chatId?: string,
  messageId?: string,
  uncensoredFallback?: UncensoredFallbackOptions,
  maxTokens?: number,
  characterId?: string,
  options?: CheapLLMTaskOptions
): Promise<CheapLLMTaskResult<T>> {
  return trackActivity(activityKindForTask(taskType), () =>
    runCheapLLMTask(
      selection,
      messages,
      userId,
      parseResponse,
      taskType,
      chatId,
      messageId,
      uncensoredFallback,
      maxTokens,
      characterId,
      options
    )
  )
}

/**
 * What the routes of one task said when they gave no text. An empty body is no
 * answer (`unanswered` on the result) unless one of them stated a refusal.
 */
interface EmptyAnswers {
  empty: boolean
  refused: boolean
}

function noteEmptyBody(noted: EmptyAnswers, verdict: RefusalVerdict): void {
  noted.empty = true
  if (verdict.refused) noted.refused = true
}

async function runCheapLLMTask<T>(
  selection: CheapLLMSelection,
  messages: LLMMessage[],
  userId: string,
  parseResponse: (content: string, notes?: AnswerNotes) => T,
  taskType?: string,
  chatId?: string,
  messageId?: string,
  uncensoredFallback?: UncensoredFallbackOptions,
  maxTokens?: number,
  characterId?: string,
  options?: CheapLLMTaskOptions
): Promise<CheapLLMTaskResult<T>> {
  // Each attempt gets its own budget rather than sharing one across the task:
  // the uncensored fallback below only fires after a *completed* call came back
  // empty, so it is a fresh attempt and deserves a fresh deadline.
  const latency: CheapLLMLatencyClass = options?.latency ?? 'background'
  const temperature = options?.temperature ?? DEFAULT_CHEAP_LLM_TEMPERATURE

  const attempt = (route: CheapLLMSelection) =>
    withDeadline(
      sendToProvider(route, messages, userId, taskType, chatId, messageId, maxTokens, characterId, latency, temperature),
      attemptBudgetFor(route, taskType, latency).deadlineMs,
      taskType,
      { chatId, characterId, provider: route.provider, model: route.modelName }
    )

  const emptyAnswers: EmptyAnswers = { empty: false, refused: false }

  try {
    let response: ProviderResponse
    try {
      response = await attempt(selection)
    } catch (firstError) {
      // One more go at a fresh socket, and only for a provider that went
      // silent. An attempt that was still answering when it ran out of budget
      // (`ranOutWhileAnswering`) would run just as long the second time, so it
      // goes straight to the stand-ins.
      //
      // A timed-out cheap pass is permanently lost otherwise: the SDK is given
      // `maxRetries: 0`, nothing downstream re-queues the work, and the job
      // that asked for it goes on to report a clean finish. A second attempt
      // costs one call and recovers most of a fat-tail miss, which is the
      // cheapest half of bug 107's fix.
      //
      // Not on the interactive path: there the operator is already waiting out
      // the budget, and doubling it to rescue an optimisation they would never
      // have noticed missing is the wrong trade.
      if (!isTimeoutFailure(firstError) || latency === 'interactive') throw firstError
      if (ranOutWhileAnswering(firstError)) {
        logger.warn('[CheapLLM] Attempt ran out of budget while still answering; not retrying the same route', {
          taskType,
          chatId,
          characterId,
          provider: selection.provider,
          model: selection.modelName,
          error: getErrorMessage(firstError),
        })
        throw firstError
      }

      logger.warn('[CheapLLM] Attempt timed out; retrying the same route once', {
        taskType,
        chatId,
        characterId,
        provider: selection.provider,
        model: selection.modelName,
        firstChunkBudgetMs: deadlineFor(selection, taskType, latency),
        error: getErrorMessage(firstError),
      })
      response = await attempt(selection)
    }

    // An empty body the provider *said* was a moderation stop goes on the
    // chat's refusal ledger. Only a stated finish reason qualifies — an empty
    // cheap-LLM body with no reason given is not evidence of a refusal.
    const emptyVerdict: RefusalVerdict | null = response.content.trim() === ''
      ? classifyRefusal({ finishReason: response.finishReason, emptyBody: true })
      : null
    if (emptyVerdict) noteEmptyBody(emptyAnswers, emptyVerdict)
    const recordCheapRefusal = async (rerouted: boolean): Promise<void> => {
      if (!chatId || !emptyVerdict?.refused) return
      const profile = selection.connectionProfileId
        ? uncensoredFallback?.availableProfiles.find(p => p.id === selection.connectionProfileId)
        : undefined
      await recordModerationRefusal({
        chatId,
        kind: 'text',
        purpose: 'cheap',
        refusedProfileId: selection.connectionProfileId ?? '',
        refusedProfileName: profile?.name ?? `${selection.provider} ${selection.modelName}`,
        provider: selection.provider,
        modelName: selection.modelName,
        evidence: emptyVerdict.evidence,
        rerouted,
      })
    }

    // Check if we should retry with an uncensored provider
    const uncensoredSelection = shouldAttemptUncensoredFallback(response.content, selection, uncensoredFallback)
    if (uncensoredSelection) {
      logger.warn('[CheapLLM] Empty response detected, retrying with uncensored provider', {
        taskType,
        chatId,
        originalProvider: selection.provider,
        originalModel: selection.modelName,
        uncensoredProvider: uncensoredSelection.provider,
        uncensoredModel: uncensoredSelection.modelName,
      })

      let retryResponse: ProviderResponse
      try {
        retryResponse = await attempt(uncensoredSelection)
      } catch (retryError) {
        await recordCheapRefusal(false)
        throw retryError
      }

      if (retryResponse.content.trim() === '') {
        await recordCheapRefusal(false)
        noteEmptyBody(emptyAnswers, classifyRefusal({ finishReason: retryResponse.finishReason, emptyBody: true }))
        throw new Error(`Empty response from both safe provider (${selection.provider}/${selection.modelName}) and uncensored provider (${uncensoredSelection.provider}/${uncensoredSelection.modelName})`)
      }

      logger.info('[CheapLLM] Uncensored fallback succeeded', {
        taskType,
        chatId,
        uncensoredProvider: uncensoredSelection.provider,
        uncensoredModel: uncensoredSelection.modelName,
        responseLength: retryResponse.content.length,
      })

      await recordCheapRefusal(true)
      response = retryResponse
      emptyAnswers.empty = false
    } else {
      await recordCheapRefusal(false)
    }

    const result = parseResponse(response.content, {
      refused: response.content.trim() === '' && emptyVerdict?.refused === true,
    })

    return {
      success: true,
      result,
      usage: response.usage,
    }
  } catch (error) {
    // Say so in the server log. `withDeadline` already reports the case where
    // *our* deadline fires, but a provider giving up on its own budget arrives
    // here as an ordinary provider error — and the plugin's own log line names
    // the provider without naming the task, so a timed-out extraction pass was
    // legible only in the debug logs stored on the message. One line here ties
    // the two together.
    logger.warn('[CheapLLM] Task failed', {
      taskType,
      chatId,
      characterId,
      provider: selection.provider,
      model: selection.modelName,
      error: getErrorMessage(error),
    })

    const fallbackResult = await attemptCheapFallbackChain(
      selection, messages, userId, parseResponse, error,
      { taskType, chatId, messageId, maxTokens, characterId, uncensoredFallback, latency, temperature },
      emptyAnswers
    )
    if (fallbackResult) return fallbackResult

    // Say *how* it was lost, not just that it was. A stated refusal is a
    // finished pass with a disappointing answer; a timeout is work that never
    // happened, and a caller that treats the two alike reports a clean finish
    // over a hole in the data (bug 107). `unanswered` marks an empty body from
    // any route of the task, whatever then became of the routes after it,
    // unless one of them stated a refusal. A timeout stays a timeout and is
    // never both. A parser that throws over a body that was not empty lands
    // here with neither flag, as a finished pass. Memory extraction's parsers
    // do not throw: they judge the answer themselves and say whether it was
    // `whole`.
    const timedOut = isTimeoutFailure(error)
    const unanswered = !timedOut && emptyAnswers.empty && !emptyAnswers.refused && !classifyRefusal({ error }).refused
    if (unanswered) {
      logger.debug('[CheapLLM] A route answered with an empty body and gave no reason; nothing was answered', {
        taskType,
        chatId,
        characterId,
      })
    }
    return {
      success: false,
      error: getErrorMessage(error),
      timedOut,
      ...(unanswered ? { unanswered: true } : {}),
    }
  }
}

/**
 * Walk the failed route's fallback chain, re-issuing the task against each
 * stand-in with a **fresh deadline**.
 *
 * A fresh budget per attempt, not a shared one: the whole reason we are here
 * is that the previous route spent its budget without answering, and charging
 * the understudy for that would guarantee it fails too. This mirrors what the
 * uncensored empty-response fallback above already does.
 *
 * Returns null when nothing was attempted or nothing worked, leaving the
 * caller to fail exactly as it did before this feature existed; a stand-in's
 * empty body is noted in `emptyAnswers`. Background
 * work never toasts — the job logs its attempt trail and moves on.
 */
async function attemptCheapFallbackChain<T>(
  selection: CheapLLMSelection,
  messages: LLMMessage[],
  userId: string,
  parseResponse: (content: string, notes?: AnswerNotes) => T,
  error: unknown,
  meta: {
    taskType?: string
    chatId?: string
    messageId?: string
    maxTokens?: number
    characterId?: string
    uncensoredFallback?: UncensoredFallbackOptions
    latency: CheapLLMLatencyClass
    temperature: number
  },
  emptyAnswers: EmptyAnswers
): Promise<CheapLLMTaskResult<T> | null> {
  const { taskType, chatId, messageId, maxTokens, characterId, uncensoredFallback, latency, temperature } = meta

  const trigger = classifyFallbackTrigger(error)
  if (!trigger) {
    logger.debug('[CheapLLM] Failure is not fallback-eligible', {
      taskType,
      chatId,
      error: getErrorMessage(error),
    })
    return null
  }

  let standIns: CheapLLMSelection[]
  try {
    standIns = await buildCheapFallbackSelections({
      selection,
      userId,
      // A stand-in for an uncensored route must itself be cleared for the
      // content, or the fallback hands it back to the moderation that refused.
      dangerous:
        uncensoredFallback?.isDangerousChat === true ||
        uncensoredFallback?.availableProfiles.find(
          (p) => p.id === selection.connectionProfileId
        )?.isDangerousCompatible === true,
      alreadyTried: selection.connectionProfileId ? [selection.connectionProfileId] : [],
      taskType,
    })
  } catch (chainError) {
    logger.warn('[CheapLLM] Could not build a fallback chain', {
      taskType,
      chatId,
      error: getErrorMessage(chainError),
    })
    return null
  }

  if (standIns.length === 0) return null

  for (const standIn of standIns) {
    logger.info('[CheapLLM] Retrying task with a stand-in', {
      taskType,
      chatId,
      trigger,
      failedProvider: selection.provider,
      failedModel: selection.modelName,
      standInProvider: standIn.provider,
      standInModel: standIn.modelName,
      standInProfileId: standIn.connectionProfileId,
    })

    try {
      const response = await withDeadline(
        sendToProvider(standIn, messages, userId, taskType, chatId, messageId, maxTokens, characterId, latency, temperature),
        attemptBudgetFor(standIn, taskType, latency).deadlineMs,
        taskType,
        { chatId, characterId, provider: standIn.provider, model: standIn.modelName }
      )

      if (response.content.trim() === '') {
        noteEmptyBody(emptyAnswers, classifyRefusal({ finishReason: response.finishReason, emptyBody: true }))
        logger.warn('[CheapLLM] Stand-in returned an empty response', {
          taskType,
          chatId,
          standInProvider: standIn.provider,
          standInModel: standIn.modelName,
        })
        continue
      }

      const result = parseResponse(response.content)

      logger.info('[CheapLLM] Stand-in answered', {
        taskType,
        chatId,
        standInProvider: standIn.provider,
        standInModel: standIn.modelName,
        responseLength: response.content.length,
      })

      return { success: true, result, usage: response.usage }
    } catch (standInError) {
      if (classifyRefusal({ error: standInError }).refused) emptyAnswers.refused = true
      logger.warn('[CheapLLM] Stand-in also failed', {
        taskType,
        chatId,
        standInProvider: standIn.provider,
        standInModel: standIn.modelName,
        error: getErrorMessage(standInError),
      })
    }
  }

  logger.warn('[CheapLLM] Fallback chain exhausted', {
    taskType,
    chatId,
    trigger,
    failedProvider: selection.provider,
    failedModel: selection.modelName,
    standInsTried: standIns.length,
  })

  return null
}

/**
 * Raised when a cheap-LLM pass was lost and its caller cannot do its job
 * without it: to a timeout, or, for a caller that counts it (`how`), to an
 * answer that was not a whole one. Carries the task type so the job's
 * `lastError` names the pass rather than the provider.
 */
export class CheapLLMTaskLostError extends Error {
  constructor(taskType: string, providerError?: string, how = 'timed out and was not retried successfully') {
    super(
      `Cheap LLM task "${taskType}" ${how}${providerError ? `: ${providerError}` : ''}`
    )
    this.name = 'CheapLLMTaskLostError'
  }
}

/**
 * Throw when a background job's cheap-LLM pass was lost to a timeout.
 *
 * The half of bug 107 that makes the other half measurable. A cheap task that
 * times out returns an unsuccessful result, and every job handler treated that
 * the same way it treats a refusal: log a warning, return, and be marked
 * COMPLETED. So the memory that was never extracted and the scene state that
 * was never derived looked, from every counter the operator has, exactly like
 * work that finished — 83 `MEMORY_EXTRACTION` and 99 `SCENE_STATE_TRACKING`
 * jobs COMPLETED in a window that lost 33 extraction passes and 12 scene ones.
 *
 * Throwing hands the job to `markFailed`, which already does the right thing:
 * exponential backoff, a retry, and DEAD with the reason attached once the
 * attempts run out. That is a third attempt at the pass on top of the
 * same-route retry, at no new machinery.
 *
 * **Only for timeouts.** A refusal, an unparseable answer or a missing key
 * would fail identically on every retry, and re-queuing those would spend the
 * backoff learning nothing. Those keep the old behaviour: log, return, done.
 */
export function throwIfLostToTimeout(
  result: Pick<CheapLLMTaskResult<unknown>, 'success' | 'timedOut' | 'error'>,
  taskType: string
): void {
  if (result.success || !result.timedOut) return
  throw new CheapLLMTaskLostError(taskType, result.error)
}
