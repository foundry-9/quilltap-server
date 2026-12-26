/**
 * Output-token ceilings, learned from the provider and applied at the door
 *
 * A connection profile's output budget is a wish; the provider decides what it
 * will accept. Z.AI answers 400 to any `max_tokens` above 131,072, and a
 * profile set past a model's real limit (943,718 on a 1M-context model, say)
 * used to fail every call that asked for its full budget. Rather than warn
 * people to fix their profiles, the host learns the real ceiling and clamps to
 * it:
 *
 *   1. **The provider's live model catalog** (`getModelCatalog`, for plugins
 *      that have one): the model's own `maxOutputTokens`, read with the call's
 *      key and base URL.
 *   2. **The provider's declared API ceiling** — `providerConfig.maxOutputTokens`
 *      in the plugin manifest, for providers with one number for every model.
 *
 * The lower of the two wins. Each (provider, base URL, key, model) is resolved
 * once and kept for {@link LEARNED_LIMITS_TTL_MS} — only
 * {@link LOCAL_LEARNED_LIMITS_TTL_MS} for a local server, whose window changes
 * when it is restarted with a different `-c` (#444); a catalog that could not
 * be read is retried after {@link FAILED_LOOKUP_RETRY_MS}
 * ({@link LOCAL_FAILED_LOOKUP_RETRY_MS} for a local server), never on every
 * call. The catalog read is bounded by {@link CATALOG_LOOKUP_TIMEOUT_MS}, and
 * a plugin reload forgets everything learned ({@link clearOutputCeilingCache}).
 *
 * **Room in the context window.** Some routes (NanoGPT's among them) answer 400
 * when the input plus `max_tokens` would pass the model's context window, and
 * some catalogs give an output limit a few tokens short of the whole window
 * (262,134 of 262,144), so a profile set to that limit could never send
 * anything. When the live catalog states the window, the request is also
 * capped to what is left after the estimated input and a margin
 * ({@link roomForOutput}).
 *
 * **A model the server no longer lists.** A single-model local server answers
 * any name with the model it has loaded, so when its catalog holds exactly one
 * model and that is not the one asked for (the server was restarted with
 * another), the loaded model's window is the one in force (#1079). Ollama is
 * left out: it loads the model a request names.
 *
 * Applied in one place: {@link withOutputCeiling} wraps every text provider the
 * registry creates, so `sendMessage` and `streamMessage` never send more than
 * the ceiling, whichever caller built the request.
 *
 * @module llm/output-ceiling
 */

import { createHash } from 'crypto'
import type { LLMParams, TextProvider } from '@quilltap/plugin-sdk'
import { logger } from '@/lib/logger'
import { throwIfRunStopped, untilRunStopped } from '@/lib/process/stoppable-runs'
import { processSingleton } from '@/lib/utils/process-singleton'
import { createSingleFlight } from '@/lib/utils/single-flight'
import { getPluginsByCapability } from '@/lib/plugins/registry'
import { countToolSchemaTokens, estimateTokens } from '@/lib/tokens/token-counter'
import { isLocalProvider } from './local-providers'
import { fillOllamaNumCtx } from './ollama-window'
import { getErrorMessage } from '@/lib/error-utils'

/** How long a failed catalog read is remembered before trying again. */
export const FAILED_LOOKUP_RETRY_MS = 10 * 60 * 1000
/** The same for a local server, which is often started after Quilltap and is cheap to ask (#993). */
export const LOCAL_FAILED_LOOKUP_RETRY_MS = 60 * 1000
/** How long learned limits are kept for a hosted provider (the catalog's own cache). */
export const LEARNED_LIMITS_TTL_MS = 60 * 60 * 1000
/** How long learned limits are kept for a local server, which may be restarted with another window. */
export const LOCAL_LEARNED_LIMITS_TTL_MS = 2 * 60 * 1000
/** The longest the first call of a session waits on the live catalog before going on without it. */
export const CATALOG_LOOKUP_TIMEOUT_MS = 5000

/** Smallest margin left between the estimated input and the window. */
export const CONTEXT_MARGIN_MIN_TOKENS = 1024
/** Margin as a share of the estimated input, when that is larger. */
export const CONTEXT_MARGIN_INPUT_SHARE = 0.1
/** The cap never goes below this: a request that large fails on its input anyway. */
export const MIN_OUTPUT_ROOM_TOKENS = 1024
/** Flat allowance for one attachment, which the text estimate cannot see. */
const ATTACHMENT_TOKEN_ALLOWANCE = 2000
/** Per-message framing (role markers and separators). */
const MESSAGE_OVERHEAD_TOKENS = 6

interface CeilingEntry {
  ceiling: number | null
  /** The model's context window on this route, when the live catalog states it. */
  contextWindow: number | null
  /** Whether the catalog that was read lists the model; see {@link LearnedWindow}. */
  modelListed: boolean | null
  /** Set when the catalog could not be read; the entry is retried after this. */
  retryAfter?: number
  /** When a successful lookup goes stale and is made again. */
  expiresAt?: number
}

/** What the live catalog said of a model's context window. */
export interface LearnedWindow {
  /** The window in force, or null when the catalog does not state one. */
  contextWindow: number | null
  /**
   * True when the catalog lists the model, false when it was read and the model
   * is not in it, null when that is not known: the catalog could not be read,
   * or the provider has none. Only a local server other than Ollama is ever
   * said not to list a model; for any other provider that is null too.
   */
  modelListed: boolean | null
}

const ceilingCache = processSingleton(
  'llm.outputCeilingCache',
  () => new Map<string, CeilingEntry>()
)

const lookups = createSingleFlight<CeilingEntry>('llm.outputCeiling')

/** Forget every learned ceiling (tests, and after a plugin reload). */
export function clearOutputCeilingCache(): void {
  ceilingCache.clear()
  lookups.clear()
}

/**
 * The output-token ceiling a provider declares in its manifest for every
 * model, or null when it declares none.
 */
export function providerOutputCeiling(provider: string): number | null {
  for (const plugin of getPluginsByCapability('LLM_PROVIDER')) {
    const config = plugin.manifest.providerConfig
    if (config?.providerName !== provider) continue
    const ceiling = config.maxOutputTokens
    return typeof ceiling === 'number' && ceiling > 0 ? ceiling : null
  }
  return null
}

function keyFor(provider: string, model: string, apiKey: string, baseUrl?: string): string {
  // Never hold a raw key in a map key; a short digest tells keys apart.
  const keyDigest = apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : 'nokey'
  return `${provider}|${baseUrl ?? ''}|${keyDigest}|${model}`
}

function lowest(...values: Array<number | null | undefined>): number | null {
  const known = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
  return known.length > 0 ? Math.min(...known) : null
}

/**
 * What a local server's catalog says when the model asked for is not in it: the
 * window of the only model it holds, if it holds just one. The catalog is the
 * one the lookup before this read, from its cache.
 */
async function windowOfUnlistedModel(
  query: { provider: string; apiKey: string; baseUrl?: string },
  model: string,
  options: { timeoutMs: number; maxAgeMs: number },
): Promise<LearnedWindow> {
  const { readProviderModelCatalog } = await import('./model-catalog')
  const catalog = await readProviderModelCatalog(query, options)
  if (!catalog) return { contextWindow: null, modelListed: null }
  const loaded = catalog.length === 1 ? catalog[0] : undefined
  const contextWindow = lowest(loaded?.contextWindow)
  logger.debug('[OutputCeiling] The local server does not list the model', {
    provider: query.provider,
    model,
    catalogSize: catalog.length,
    loadedModel: loaded?.id,
    contextWindow,
  })
  return { contextWindow, modelListed: false }
}

async function lookUp(
  provider: string,
  model: string,
  apiKey: string,
  baseUrl: string | undefined,
): Promise<CeilingEntry> {
  const declared = providerOutputCeiling(provider)
  const isLocal = isLocalProvider(provider)
  const ttl = isLocal ? LOCAL_LEARNED_LIMITS_TTL_MS : LEARNED_LIMITS_TTL_MS
  try {
    const { lookupLiveModelEntry } = await import('./model-catalog')
    // A local server's cached catalog may describe the window it had before
    // a restart: read one no older than the entry it feeds.
    const options = { timeoutMs: CATALOG_LOOKUP_TIMEOUT_MS, maxAgeMs: ttl }
    const entry = await lookupLiveModelEntry({ provider, modelName: model, apiKey, baseUrl }, options)
    const learned: LearnedWindow = !entry && isLocal && provider !== 'OLLAMA'
      ? await windowOfUnlistedModel({ provider, apiKey, baseUrl }, model, options)
      : { contextWindow: lowest(entry?.contextWindow), modelListed: entry ? true : null }
    return {
      ceiling: lowest(declared, entry?.maxOutputTokens),
      ...learned,
      expiresAt: Date.now() + ttl,
    }
  } catch (error) {
    logger.debug('[OutputCeiling] Live catalog unavailable; using the declared ceiling for now', {
      provider,
      model,
      error: getErrorMessage(error),
    })
    return { ceiling: declared, contextWindow: null, modelListed: null, retryAfter: Date.now() + (isLocal ? LOCAL_FAILED_LOOKUP_RETRY_MS : FAILED_LOOKUP_RETRY_MS) }
  }
}

/** The learned limits for a route, looked up again once they go stale. */
async function resolveLimits(
  provider: string,
  model: string,
  apiKey: string,
  baseUrl?: string,
): Promise<CeilingEntry> {
  const key = keyFor(provider, model, apiKey, baseUrl)
  const cached = ceilingCache.get(key)
  // An entry without `contextWindow` or `modelListed` was cached by an older build of this
  // module in the same process (dev hot reload); look it up again.
  const now = Date.now()
  if (
    cached
    && cached.contextWindow !== undefined
    && cached.modelListed !== undefined
    && (cached.retryAfter === undefined || now < cached.retryAfter)
    && (cached.expiresAt === undefined || now < cached.expiresAt)
  ) {
    return cached
  }
  if (cached) {
    logger.debug('[OutputCeiling] Learned limits are stale; looking them up again', {
      provider,
      model,
      failedBefore: cached.retryAfter !== undefined,
    })
  }

  return lookups.run(key, () => lookUp(provider, model, apiKey, baseUrl)
    .then((entry) => {
      ceilingCache.set(key, entry)
      logger.debug('[OutputCeiling] Learned output ceiling', {
        provider,
        model,
        ceiling: entry.ceiling,
        contextWindow: entry.contextWindow,
        modelListed: entry.modelListed,
        provisional: entry.retryAfter !== undefined,
      })
      return entry
    }))
}

/** A rough count of the tokens a request's input occupies. */
export function estimateInputTokens(params: LLMParams): number {
  let total = countToolSchemaTokens(params.tools)
  for (const message of params.messages ?? []) {
    total += MESSAGE_OVERHEAD_TOKENS + estimateTokens(typeof message.content === 'string' ? message.content : '')
    if (message.reasoningContent) total += estimateTokens(message.reasoningContent)
    if (message.toolCalls?.length) total += estimateTokens(JSON.stringify(message.toolCalls))
    total += (message.attachments?.length ?? 0) * ATTACHMENT_TOKEN_ALLOWANCE
  }
  return total
}

/**
 * The output tokens a context window has room for after this request's
 * input: the window less the estimated input and a margin for what the
 * estimate misses. Never below {@link MIN_OUTPUT_ROOM_TOKENS}.
 */
export function roomForOutput(contextWindow: number, params: LLMParams): number {
  const input = estimateInputTokens(params)
  const margin = Math.max(CONTEXT_MARGIN_MIN_TOKENS, Math.ceil(input * CONTEXT_MARGIN_INPUT_SHARE))
  return Math.max(MIN_OUTPUT_ROOM_TOKENS, contextWindow - input - margin)
}

/**
 * The most output tokens this provider will accept for this model, as far as
 * the provider has told us, or null when it has not said. Resolved per
 * (provider, base URL, key, model) and kept for a while (see the module doc).
 */
export async function resolveOutputCeiling(
  provider: string,
  model: string,
  apiKey: string,
  baseUrl?: string,
): Promise<number | null> {
  return (await resolveLimits(provider, model, apiKey, baseUrl)).ceiling
}

/**
 * The model's context window on this route as the provider's live catalog
 * states it, or null when it states none (or could not be read). The same
 * learned entry {@link clampToOutputCeiling} reads, so asking costs a lookup
 * only when the request about to be sent would have made it anyway.
 */
export async function resolveLearnedContextWindow(
  provider: string,
  model: string,
  apiKey: string,
  baseUrl?: string,
): Promise<number | null> {
  return (await resolveLearnedWindow(provider, model, apiKey, baseUrl)).contextWindow
}

/**
 * {@link resolveLearnedContextWindow}, with why there is no window when there
 * is none: a server that cannot be asked, or states no window for a model it
 * lists, is not a server that no longer has the model.
 */
export async function resolveLearnedWindow(
  provider: string,
  model: string,
  apiKey: string,
  baseUrl?: string,
): Promise<LearnedWindow> {
  const { contextWindow, modelListed } = await resolveLimits(provider, model, apiKey, baseUrl)
  return { contextWindow, modelListed }
}

/**
 * `params` with `maxTokens` lowered to the ceiling, and to the room the
 * context window has left, when it is above either.
 */
export async function clampToOutputCeiling(
  provider: string,
  baseUrl: string | undefined,
  params: LLMParams,
  apiKey: string,
): Promise<LLMParams> {
  if (typeof params.maxTokens !== 'number') return params
  const { ceiling, contextWindow } = await resolveLimits(provider, params.model, apiKey, baseUrl)
  let maxTokens = params.maxTokens
  if (ceiling !== null && maxTokens > ceiling) {
    logger.info('[OutputCeiling] Lowered max tokens to the provider ceiling', {
      provider,
      model: params.model,
      requested: maxTokens,
      ceiling,
    })
    maxTokens = ceiling
  }
  if (contextWindow !== null) {
    const room = roomForOutput(contextWindow, params)
    if (maxTokens > room) {
      logger.info('[OutputCeiling] Lowered max tokens to the room left in the context window', {
        provider,
        model: params.model,
        requested: maxTokens,
        contextWindow,
        room,
      })
      maxTokens = room
    }
  }
  return maxTokens === params.maxTokens ? params : { ...params, maxTokens }
}

/**
 * Wrap a text provider so every request it sends is clamped to the learned
 * ceiling, and an Ollama request that names no window is given one. Every
 * other member passes through untouched.
 */
export function withOutputCeiling(
  provider: string,
  baseUrl: string | undefined,
  target: TextProvider,
): TextProvider {
  // An Ollama request that names no window is given the one its server
  // would load (`lib/llm/ollama-window.ts`, #778), then clamped as any other.
  const prepare = async (params: LLMParams, apiKey: string): Promise<LLMParams> => {
    const prepared = await clampToOutputCeiling(
      provider,
      baseUrl,
      provider === 'OLLAMA' ? await fillOllamaNumCtx(baseUrl, params) : params,
      apiKey,
    )
    // The limits may have been looked up over the network; a request whose run
    // the lock stopped meanwhile is not sent.
    throwIfRunStopped()
    return prepared
  }
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop === 'sendMessage') {
        // The lock stops waiting for a call made inside a run it has stopped.
        return (params: LLMParams, apiKey: string) =>
          untilRunStopped(async () => obj.sendMessage(await prepare(params, apiKey), apiKey))
      }
      if (prop === 'streamMessage') {
        return async function* (params: LLMParams, apiKey: string) {
          yield* obj.streamMessage(await prepare(params, apiKey), apiKey)
        }
      }
      const value = Reflect.get(obj, prop, receiver)
      return typeof value === 'function' ? value.bind(obj) : value
    },
  })
}
