/**
 * Model Context Window Data
 * Sprint 5: Context Management
 *
 * Provides context window size information for LLM models.
 * Used by the context manager to determine how many tokens
 * can be included in a request.
 *
 * Every model fact is read in one order (profile-kernel spec §5.11): the
 * profile, then observed evidence, the provider's live catalog, the plugin's
 * model table, OpenRouter's public catalogue, the host's per-model tables,
 * the plugin's provider-wide declaration, the host's per-provider table, and
 * last a hard default. Model-specific beats provider-wide; within a level the
 * plugin beats the host. This file is the synchronous reader of that order
 * for the context window (it skips the asynchronous sources: observed, live
 * catalog, OpenRouter public; a local server's own figure is read from what
 * {@link learnContextWindow} last learned), and it holds the host's tables, which
 * `lookupModelFacts` (`model-catalog.ts`) also reads through
 * {@link findHostModelFacts}. A model is found in every table by
 * `findModelEntry` (`model-entry.ts`): no substring matching.
 */

import type { ContextWindowInForce, ContextWindowInForceSource } from '@/lib/api/contract/responses/profiles'
import { OLLAMA_UNSTATED_CONTEXT_WINDOW, ensureOllamaWindow, ollamaUnstatedWindow, peekLearnedOllamaWindow } from './ollama-window'
import { ensureLocalServerWindow, peekLocalServerWindow, windowIsInServerCatalog } from './local-server-window'
import { Provider } from '@/lib/schemas/types'
import { FALLBACK_PRICING } from './pricing'
import { getDeclaredContextWindow, getStaticModelInfo } from '@/lib/plugins/provider-registry'
import { getModelClass } from './model-classes'
import { findModelEntry } from './model-entry'
import { logger } from '@/lib/logger'

/** The window when nothing at all is known about a provider or its model. */
export const HARD_DEFAULT_CONTEXT_WINDOW = 8192

/**
 * Default context window sizes by provider when model is unknown: the host's
 * per-provider table, read after the plugin's own `defaultContextWindow`.
 * These are conservative defaults to ensure we don't exceed limits
 */
const DEFAULT_CONTEXT_BY_PROVIDER: Record<Provider, number> = {
  ANTHROPIC: 200000,      // Claude models have 200k context
  OPENAI: 128000,         // GPT-4o has 128k, older models have less
  GOOGLE: 1000000,        // Gemini 1.5/2.0 has 1M context
  GROK: 131072,           // Grok-2 has 128k context
  OLLAMA: 8192,           // Default for local models (varies widely)
  OPENROUTER: 128000,     // Depends on model, use conservative default
  OPENAI_COMPATIBLE: 8192, // Unknown, use very conservative
}

/**
 * The host's per-model context table, read after the plugin's model table
 * and before `FALLBACK_PRICING`. Keyed by model id whatever the provider (an
 * OpenRouter-style `vendor/model` id also answers to its bare model name,
 * through `findModelEntry`). Three `vendor/model` entries repeat the
 * OpenRouter plugin's table, which is read first for OpenRouter; they stay
 * for the other gateways (NanoGPT, an OpenAI-compatible server) that take the
 * same ids and whose plugins do not list them.
 */
const MODEL_CONTEXT_OVERRIDES: Record<string, number> = {
  // Ollama models - context varies by model and system memory
  'llama3.2:3b': 131072,
  'llama3.1:8b': 131072,
  'llama3.1:70b': 131072,
  'mistral:7b': 32768,
  'mixtral:8x7b': 32768,
  'codellama:7b': 16384,
  'phi3:mini': 4096,
  'qwen2:7b': 32768,

  // OpenRouter specific models
  'anthropic/claude-3-opus': 200000,
  'anthropic/claude-3-sonnet': 200000,
  'anthropic/claude-3-haiku': 200000,
  'openai/gpt-4-turbo': 128000,
  'openai/gpt-4': 8192,
  'google/gemini-pro': 1000000,

  // Older OpenAI models
  'gpt-4-0613': 8192,
  'gpt-4-32k': 32768,
  'gpt-3.5-turbo-16k': 16385,
}

const MODEL_CONTEXT_OVERRIDE_ENTRIES: ReadonlyArray<{ id: string; contextWindow: number }> =
  Object.entries(MODEL_CONTEXT_OVERRIDES).map(([id, contextWindow]) => ({ id, contextWindow }))

/** What the host's per-model tables say about one model. */
export interface HostModelFacts {
  contextWindow?: number
  maxOutputTokens?: number
  supportsTools?: boolean
  supportsImages?: boolean
}

function positive(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * The host's per-model tables for a model on a provider: the context
 * override table, then `FALLBACK_PRICING` (its context, output limit and
 * capabilities). Null when neither names the model.
 */
export function findHostModelFacts(provider: string, modelName: string): HostModelFacts | null {
  const override = findModelEntry(MODEL_CONTEXT_OVERRIDE_ENTRIES, modelName)
  const priced = findModelEntry(
    (FALLBACK_PRICING[provider as Provider] ?? []).map(m => ({ ...m, id: m.modelId })),
    modelName
  )
  if (!override && !priced) return null
  const facts: HostModelFacts = {}
  const contextWindow = override?.contextWindow ?? positive(priced?.contextLength)
  if (contextWindow !== undefined) facts.contextWindow = contextWindow
  const maxOutputTokens = positive(priced?.maxCompletionTokens)
  if (maxOutputTokens !== undefined) facts.maxOutputTokens = maxOutputTokens
  if (typeof priced?.supportsTools === 'boolean') facts.supportsTools = priced.supportsTools
  if (typeof priced?.supportsVision === 'boolean') facts.supportsImages = priced.supportsVision
  return facts
}

/** Which step of the order answered a context-window lookup. */
export type ContextWindowSourceKind = 'plugin-table' | 'host-table' | 'plugin-default' | 'host-default' | 'default'

/**
 * Get context window size for a model, and which step of the order gave it.
 * The synchronous reader of §5.11's order, without the profile (see
 * {@link resolveContextWindow}): the plugin's model table, the host's
 * per-model tables, the plugin's `defaultContextWindow`, the host's
 * per-provider table, then {@link HARD_DEFAULT_CONTEXT_WINDOW}.
 */
export function lookupModelContextLimit(
  provider: Provider,
  modelName: string
): { contextWindow: number; source: ContextWindowSourceKind } {
  const answer = (contextWindow: number, source: ContextWindowSourceKind) => {
    logger.debug('[ModelContext] Context window resolved', { provider, modelName, contextWindow, source })
    return { contextWindow, source }
  }

  const pluginEntry = findModelEntry(getStaticModelInfo(provider), modelName)
  const pluginWindow = positive(pluginEntry?.contextWindow)
  if (pluginWindow !== undefined) return answer(pluginWindow, 'plugin-table')

  const hostWindow = findHostModelFacts(provider, modelName)?.contextWindow
  if (hostWindow !== undefined) return answer(hostWindow, 'host-table')

  const declared = positive(getDeclaredContextWindow(provider))
  if (declared !== undefined) return answer(declared, 'plugin-default')

  const hostDefault = positive(DEFAULT_CONTEXT_BY_PROVIDER[provider])
  if (hostDefault !== undefined) return answer(hostDefault, 'host-default')

  return answer(HARD_DEFAULT_CONTEXT_WINDOW, 'default')
}

/**
 * Get context window size for a model (see {@link lookupModelContextLimit}).
 *
 * @param provider The LLM provider
 * @param modelName The model name/identifier
 * @returns Context window size in tokens
 */
export function getModelContextLimit(
  provider: Provider,
  modelName: string
): number {
  return lookupModelContextLimit(provider, modelName).contextWindow
}

/**
 * Minimal profile shape needed to resolve a context window. Kept structural so
 * callers can pass a full `ConnectionProfile` or any subset carrying the field.
 */
export interface ContextWindowSource {
  maxContext?: number | null
  /** The profile's provider parameters; for Ollama an explicit `num_ctx` here is the window. */
  parameters?: unknown
  /** The profile's server; for a local profile that states no window, the one whose own figure is used. */
  baseUrl?: string | null
  /** The profile's stored key, for asking a local server that wants one. */
  apiKeyId?: string | null
}

export { OLLAMA_UNSTATED_CONTEXT_WINDOW }

/** An explicit positive `num_ctx` in a profile's provider parameters, if any. */
function explicitNumCtx(parameters: unknown): number | undefined {
  if (!parameters || typeof parameters !== 'object') return undefined
  const value = (parameters as Record<string, unknown>).num_ctx
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * Resolve the effective context window for a request.
 *
 * **This is the single source of truth for "how big is this model's window".**
 * The profile's user-set Max Context wins over any table lookup: the tables are
 * keyed by model name and go stale the moment someone points Ollama or an
 * OpenAI-compatible endpoint at a model the table has never heard of, at which
 * point `getModelContextLimit` silently returns a conservative provider default
 * (8192 for OLLAMA / OPENAI_COMPATIBLE). Budgeting a 64k model as 8k truncates
 * conversation history on every turn and reports nothing but a vague
 * "conversation is getting long" warning.
 *
 * Callers that hold a profile must route through here rather than calling
 * `getModelContextLimit` directly, or the budget and the compression trigger
 * end up working from two different windows.
 *
 * **For Ollama this is also the `num_ctx` every request carries**, so the
 * window budgeted is the window the server loads (#770): an explicit `num_ctx`
 * in the profile's parameters, else Max Context (`profileParams` sends either),
 * else the window learned from the profile's server (#778,
 * `lib/llm/ollama-window.ts`, which puts it on the request at the provider
 * door), and until that is known the looked-up figure capped at
 * {@link OLLAMA_UNSTATED_CONTEXT_WINDOW}.
 *
 * **Another local server with a live catalog (llama.cpp) fixes its window at
 * launch**, so with no Max Context the figure learned from it (#993,
 * `lib/llm/local-server-window.ts`) outranks every table; the lookup answers
 * only until one is learned.
 *
 * @param provider The LLM provider
 * @param modelName The model name/identifier
 * @param profile Connection profile whose `maxContext` overrides the lookup
 * @returns Context window size in tokens
 */
export function resolveContextWindow(
  provider: Provider,
  modelName: string,
  profile?: ContextWindowSource | null
): number {
  // Ollama is loaded with what the request says. An explicit `num_ctx` in the
  // profile's parameters is sent as it is, so it is the window.
  if (provider === 'OLLAMA') {
    const numCtx = explicitNumCtx(profile?.parameters)
    if (numCtx !== undefined) return numCtx
  }

  if (profile?.maxContext != null && profile.maxContext > 0) {
    return profile.maxContext
  }

  if (windowIsInServerCatalog(provider)) {
    const learned = peekLocalServerWindow({ provider, modelName, baseUrl: profile?.baseUrl })
    if (learned !== null) return learned
  }

  const looked = getModelContextLimit(provider, modelName)
  // With nothing stated, Ollama is given the window its server would load
  // (learned at the provider door), and a modest one until that is known.
  return provider === 'OLLAMA' ? ollamaUnstatedWindow(profile?.baseUrl, modelName, looked) : looked
}

/**
 * Which asking settles the window of a profile that leaves it to its server:
 * Ollama's own, or a local server's live catalog. Null when the profile states
 * a window, or its provider has no server to ask.
 */
function serverThatSetsWindow(provider: Provider, profile?: ContextWindowSource | null): 'ollama' | 'catalog' | null {
  if (profile?.maxContext != null && profile.maxContext > 0) return null
  if (provider === 'OLLAMA') return explicitNumCtx(profile?.parameters) === undefined ? 'ollama' : null
  return windowIsInServerCatalog(provider) ? 'catalog' : null
}

/**
 * Is {@link resolveContextWindow}'s answer the window, or only a guess to plan
 * with? It is a guess for an Ollama or llama.cpp profile that states none,
 * until its server has said. A request may be trimmed to a guess, and never refused on
 * one: the server may hold far more.
 */
export function isContextWindowKnown(
  provider: Provider,
  modelName: string,
  profile?: ContextWindowSource | null,
): boolean {
  switch (serverThatSetsWindow(provider, profile)) {
    case 'ollama':
      return peekLearnedOllamaWindow(profile?.baseUrl, modelName) !== null
    case 'catalog':
      return peekLocalServerWindow({ provider, modelName, baseUrl: profile?.baseUrl }) !== null
    default:
      return true
  }
}

/**
 * Ask for a window that is not known yet, before a request is planned or
 * measured against it (#778's asking, `ensureOllamaWindow`, which the provider
 * door would make in any case before it sends; or a local server's catalog,
 * #993, `ensureLocalServerWindow`). Nothing to do for a window the profile
 * states, or for a provider whose window only a table gives. Never throws: a server that cannot be asked
 * leaves the window unknown. `signal` gives up the waiting, not the asking.
 */
export async function learnContextWindow(
  provider: Provider,
  modelName: string,
  profile?: ContextWindowSource | null,
  signal?: AbortSignal,
): Promise<void> {
  const server = serverThatSetsWindow(provider, profile)
  if (!server || signal?.aborted) return
  const asked = server === 'ollama'
    ? ensureOllamaWindow(profile?.baseUrl, modelName)
    : ensureLocalServerWindow({ provider, modelName, baseUrl: profile?.baseUrl, apiKeyId: profile?.apiKeyId })
  if (!signal) {
    await asked
    return
  }
  let giveUp = () => {}
  const stopped = new Promise<void>((resolve) => { giveUp = resolve })
  signal.addEventListener('abort', giveUp, { once: true })
  try {
    await Promise.race([asked, stopped])
  } finally {
    signal.removeEventListener('abort', giveUp)
  }
}

/**
 * The window in force for a profile, with its source, for the profile form
 * (#778). Reads what {@link resolveContextWindow} reads and never asks a
 * server; `contextWindow` is always that function's answer.
 */
export function describeContextWindow(
  provider: Provider,
  modelName: string,
  profile?: ContextWindowSource | null,
): ContextWindowInForce {
  const contextWindow = resolveContextWindow(provider, modelName, profile)
  const size = `${contextWindow.toLocaleString('en-US')} tokens`
  const answer = (source: ContextWindowInForceSource, description: string) => ({ contextWindow, source, description })

  if (provider === 'OLLAMA' && explicitNumCtx(profile?.parameters) !== undefined) {
    return answer('num-ctx', `Window in force: ${size}, from num_ctx in this profile's parameters.`)
  }
  if (profile?.maxContext != null && profile.maxContext > 0) {
    return answer('max-context', `Window in force: ${size}, from Max Context.`)
  }
  if (provider === 'OLLAMA') {
    const learned = peekLearnedOllamaWindow(profile?.baseUrl, modelName)
    if (!learned) {
      return answer('server-unasked', `Window in force: ${size} until the Ollama server has been asked what it loads this model with, which happens on the first request.`)
    }
    if (learned.source === 'modelfile') {
      return answer('server-modelfile', `Window in force: ${size}, from num_ctx in the model's Modelfile on the Ollama server.`)
    }
    if (learned.source === 'loaded') {
      return answer('server-loaded', `Window in force: ${size}, the Ollama server's own default for this model.`)
    }
    const said = learned.serverFigure ? ` The server's own figure was ${learned.serverFigure.toLocaleString('en-US')}.` : ''
    return answer('server-floor', `Window in force: ${size}, the least Quilltap asks Ollama for.${said}`)
  }
  if (serverThatSetsWindow(provider, profile) === 'catalog') {
    return peekLocalServerWindow({ provider, modelName, baseUrl: profile?.baseUrl }) !== null
      ? answer('server-reported', `Window in force: ${size}, reported by the server.`)
      : answer('server-unasked', `Window in force: ${size} until the server says what it runs this model with. If this does not change, check that the server is running and has the model loaded.`)
  }
  const looked = lookupModelContextLimit(provider, modelName)
  return looked.source === 'plugin-table' || looked.source === 'host-table'
    ? answer('model-table', `Window in force: ${size}, from Quilltap's model tables.`)
    : answer('provider-default', `Window in force: ${size}, a default: this model is not in Quilltap's tables. Set Max Context, or run Auto-Configure, if it can hold more.`)
}

/**
 * Fraction of the context window held back beyond the response reserve, to
 * absorb the gap between our character-based token estimates and the model's
 * real tokenizer.
 */
export const CONTEXT_SAFETY_MARGIN_RATIO = 0.10

/**
 * The least room a reply is left when the input runs past
 * {@link computeSafeInputLimit}: below this the request is not sent.
 */
export const MIN_RESPONSE_ROOM_TOKENS = 1024

/**
 * The most each fixed part of a request may take of the safe input limit.
 * The budgets below have floors (4,000 tokens of system prompt, 2,000 of
 * memories) that suit a large window and add up to more than a small one
 * holds; these shares cap them, so the parts of a request always sum to less
 * than the input budget and the rest is left for the conversation (#770).
 * On a window of about 32,000 tokens or more the caps on the system prompt,
 * memories and knowledge change nothing.
 */
export const INPUT_BUDGET_SHARES = {
  systemPrompt: 0.40,
  toolSchemas: 0.25,
  memories: 0.10,
  knowledge: 0.05,
} as const

/**
 * The line a request is refused above: the window less the safety margin and
 * {@link MIN_RESPONSE_ROOM_TOKENS}. Between the safe input limit and this
 * line a request still goes out, with less room for its reply; the token
 * counts are estimates, and a turn is not refused on a near miss.
 */
export function computeHardInputLimit(totalLimit: number): number {
  const safetyMargin = Math.ceil(totalLimit * CONTEXT_SAFETY_MARGIN_RATIO)
  return Math.max(1000, totalLimit - safetyMargin - MIN_RESPONSE_ROOM_TOKENS)
}

/**
 * The ceiling the outgoing payload must fit under: window, less the response
 * reserve, less the safety margin.
 *
 * **Everything that packs the payload and everything that validates it must use
 * this same number.** They used not to: the context builder filled to
 * `totalLimit − responseReserve` while the pre-send check warned above
 * `totalLimit − responseReserve − 10%`, so the builder always aimed past the
 * line the validator drew and a full context reported an overage it had been
 * told to produce.
 *
 * @param totalLimit The model's context window
 * @param responseReserve Tokens held back for the response
 * @returns Safe input limit in tokens (floored at 1000)
 */
export function computeSafeInputLimit(totalLimit: number, responseReserve: number): number {
  const safetyMargin = Math.ceil(totalLimit * CONTEXT_SAFETY_MARGIN_RATIO)

  // Ensure we have at least some room for input
  return Math.max(1000, totalLimit - responseReserve - safetyMargin)
}

/**
 * Get safe context limit (with buffer for response)
 * Returns the amount we can use for input (prompt + history)
 *
 * @param provider The LLM provider
 * @param modelName The model name/identifier
 * @param maxResponseTokens Maximum tokens to reserve for response
 * @param profile Connection profile whose `maxContext` overrides the lookup
 * @returns Safe input context limit in tokens
 */
export function getSafeInputLimit(
  provider: Provider,
  modelName: string,
  maxResponseTokens: number = 4096,
  profile?: ContextWindowSource | null
): number {
  return computeSafeInputLimit(
    resolveContextWindow(provider, modelName, profile),
    maxResponseTokens
  )
}

/**
 * Check if a model supports extended context
 * (> 32k tokens)
 *
 * @param provider The LLM provider
 * @param modelName The model name/identifier
 * @returns true if model has > 32k context
 */
export function hasExtendedContext(
  provider: Provider,
  modelName: string
): boolean {
  return getModelContextLimit(provider, modelName) > 32768
}

/**
 * Get recommended context allocation for different purposes
 *
 * @param provider The LLM provider
 * @param modelName The model name/identifier
 * @param profile Connection profile whose `maxContext` overrides the lookup
 * @returns Object with recommended token allocations
 */
export function getRecommendedContextAllocation(
  provider: Provider,
  modelName: string,
  profile?: ContextWindowSource | null
): {
  totalLimit: number
  systemPrompt: number
  memories: number
  knowledge: number
  /** The most the tool schemas may take; a larger slate is cut to it (`fitToolsToBudget`). */
  toolSchemas: number
  conversationSummary: number
  recentMessages: number
  responseReserve: number
  safetyMargin: number
  safeInputLimit: number
} {
  const totalLimit = resolveContextWindow(provider, modelName, profile)

  // Scale allocations as percentages of total context, with minimum floors.
  // System prompt gets up to 20%: a fleshed-out character (description,
  // personality, scenarios, system prompts, multi-character context,
  // wardrobe, tool instructions, status reminders, mentioned-characters
  // dossier) routinely runs 4–10k tokens, and the previous 5%/1000-floor
  // budget caused recently-appended sections to be lopped off the end.
  const responseReserve = totalLimit >= 200000 ? 8192
    : totalLimit >= 100000 ? 4096
    : totalLimit >= 32000 ? 4096
    : 2048
  const safeInputLimit = computeSafeInputLimit(totalLimit, responseReserve)
  // A floor suits a large window; on a small one it is capped at the part's
  // share of the input budget (INPUT_BUDGET_SHARES).
  const share = (ratio: number) => Math.floor(safeInputLimit * ratio)
  const systemPrompt = Math.min(Math.max(4000, Math.floor(totalLimit * 0.20)), share(INPUT_BUDGET_SHARES.systemPrompt))
  const memories = Math.min(Math.max(2000, Math.floor(totalLimit * 0.04)), share(INPUT_BUDGET_SHARES.memories))
  // Knowledge: per-turn recall of relevant files from the responding
  // character's vault Knowledge/ folder. Floor of 800 fits roughly one full
  // inline file (≤500-token body + frontmatter + framing) or several
  // pointer entries; 2% of total context lets larger windows scale up.
  const knowledge = Math.min(Math.max(800, Math.floor(totalLimit * 0.02)), share(INPUT_BUDGET_SHARES.knowledge))
  const conversationSummary = Math.max(1000, Math.floor(totalLimit * 0.02))
  // Tool schemas ride beside the messages and count against the same window.
  const toolSchemas = share(INPUT_BUDGET_SHARES.toolSchemas)
  const recentMessages = totalLimit >= 200000 ? totalLimit * 0.6
    : totalLimit >= 100000 ? totalLimit * 0.55
    : totalLimit >= 32000 ? totalLimit * 0.5
    : totalLimit * 0.4

  return {
    totalLimit,
    systemPrompt,
    memories,
    knowledge,
    toolSchemas,
    conversationSummary,
    recentMessages,
    responseReserve,
    safetyMargin: Math.ceil(totalLimit * CONTEXT_SAFETY_MARGIN_RATIO),
    safeInputLimit,
  }
}

/**
 * Determine if conversation needs summarization
 * based on message count and token usage
 *
 * @param messageCount Number of messages in conversation
 * @param estimatedTokens Estimated tokens used by messages
 * @param contextLimit Total context limit
 * @returns true if summarization is recommended
 */
export function shouldSummarizeConversation(
  messageCount: number,
  estimatedTokens: number,
  contextLimit: number
): boolean {
  // Summarize if we're using more than 60% of context
  const usagePercent = (estimatedTokens / contextLimit) * 100

  if (usagePercent > 60) {
    return true
  }

  // Or if we have more than 20 messages
  if (messageCount > 20) {
    return true
  }

  return false
}

/**
 * Calculate how many recent messages to keep in full
 * based on context constraints
 *
 * @param availableTokens Tokens available for recent messages
 * @param averageMessageTokens Average tokens per message
 * @returns Number of recent messages to keep
 */
export function calculateRecentMessageCount(
  availableTokens: number,
  averageMessageTokens: number = 150
): number {
  const count = Math.floor(availableTokens / averageMessageTokens)
  // Keep at least 4 messages (2 exchanges) and cap at 100
  return Math.max(4, Math.min(100, count))
}

// ============================================================================
// BUDGET-DRIVEN CONTEXT COMPRESSION
// ============================================================================

/** Budget ratio: conversation history should not exceed 50% of max_available */
export const CONTEXT_HISTORY_BUDGET_RATIO = 0.50

/** Budget ratio: recalled memories should not exceed 20% of max_available */
export const MEMORY_BUDGET_RATIO = 0.20

/** Default max context window when no profile/model info is available */
export const DEFAULT_MAX_CONTEXT = 128000

/** Default max output tokens when no profile/model info is available */
export const DEFAULT_MAX_TOKENS = 8000

/** Minimum floor for max_available to prevent degenerate cases */
const MIN_MAX_AVAILABLE = 4096

/**
 * Resolve the effective maxTokens (max output) for a connection profile.
 *
 * Resolution order:
 * 1. Profile's top-level maxTokens field (explicit user override for budget calculation)
 * 2. Model class maxOutput (from profile's modelClass tier)
 * 3. Default: 8000
 *
 * NOTE: We intentionally do NOT read from parameters.max_tokens / parameters.maxTokens.
 * That value is the per-request generation cap (often set to the model's maximum, e.g. 128K),
 * not a realistic output expectation. Using it would produce nonsensical budgets
 * (e.g., 200K context - 2*128K = negative).
 */
export function resolveMaxTokens(profile: {
  maxTokens?: number | null
  modelClass?: string | null
  parameters?: Record<string, unknown>
}): number {
  // 1. Explicit profile override (top-level field set specifically for budget calculation)
  if (profile.maxTokens != null && profile.maxTokens > 0) {
    return profile.maxTokens
  }

  // 2. Model class
  if (profile.modelClass) {
    const mc = getModelClass(profile.modelClass)
    if (mc) {
      return mc.maxOutput
    }
  }

  // 4. Default
  return DEFAULT_MAX_TOKENS
}

/**
 * Calculate the maximum available tokens for a prompt (max_available).
 *
 * Formula: max_available = maxContext - (2 * maxTokens)
 *
 * The 2x multiplier reserves space for both the response and a safety buffer
 * (e.g., extended thinking, tool call overhead).
 *
 * @returns maxAvailable (floored at MIN_MAX_AVAILABLE), plus the resolved maxContext and maxTokens
 */
export function calculateMaxAvailable(
  provider: Provider,
  modelName: string,
  profile: {
    maxContext?: number | null
    maxTokens?: number | null
    modelClass?: string | null
    parameters?: Record<string, unknown>
  }
): { maxAvailable: number; maxContext: number; maxTokens: number } {
  // Resolve maxContext: profile override -> model lookup -> default
  const maxContext = resolveContextWindow(provider, modelName, profile) || DEFAULT_MAX_CONTEXT

  // Resolve maxTokens
  const maxTokens = resolveMaxTokens(profile)

  // Cap maxTokens so it never consumes more than 20% of maxContext
  // Model classes and parameters often set maxOutput to the model's absolute ceiling
  // (e.g., 128K on a 200K model), which would make maxAvailable negative.
  // The 2x multiplier already provides generous headroom for response + overhead.
  const cappedMaxTokens = Math.min(maxTokens, Math.floor(maxContext * 0.20))

  // Calculate available budget
  const maxAvailable = Math.max(maxContext - (2 * cappedMaxTokens), MIN_MAX_AVAILABLE)

  return { maxAvailable, maxContext, maxTokens: cappedMaxTokens }
}
