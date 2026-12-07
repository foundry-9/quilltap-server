/**
 * Model Catalog Facts
 *
 * What is *known* about a model as served by a given provider, gathered from
 * structured sources before anything is guessed. Used by connection-profile
 * Auto-Configure, which asks an LLM only for what this cannot answer, and by
 * every turn's native-or-text tool decision (`resolveNativeToolSupport`, at
 * the end of this file, which has its own order and never reads the logs).
 *
 * Sources, strongest first (a field takes the first source that states it):
 *
 * 0. **Observed tool reliability** — for `supportsTools` only: whether native
 *    tool calls have actually worked on this route, read from the LLM logs of
 *    the profiles that share its provider, model and base URL
 *    (`lib/llm/tool-reliability.ts`). Used only when the evidence is
 *    decisive, and then it outranks every catalog: a catalog says what a
 *    route claims, the logs what it did.
 * 1. **The provider's live catalog** — the plugin's `getModelCatalog`, read
 *    with the profile's own key and base URL. True of this model *on this
 *    route*, so it is the only source trusted for tool and image support on a
 *    provider other than OpenRouter.
 * 2. **The plugin's static model table** — `getModelInfo()`.
 * 3. **OpenRouter's public catalog** — the upstream model's published limits.
 *    Used for context and output only (plus tool / image support when the
 *    profile's provider *is* OpenRouter): what OpenRouter's route supports is
 *    not evidence about another provider's.
 *
 * @module llm/model-catalog
 */

import { createHash } from 'crypto'
import type { ModelInfo } from '@quilltap/plugin-types'
import type { Provider } from '@/lib/schemas/types'
import {
  getConfigRequirements,
  getProviderMetadata,
  getProviderModelCatalog,
  getStaticModelInfo,
  hasModelCatalog,
} from '@/lib/plugins/provider-registry'
import { findOpenRouterPublicModel, getPricingCache } from '@/lib/llm/pricing-fetcher'
import { FALLBACK_PRICING } from '@/lib/llm/pricing'
import { providerRequiresApiKey } from '@/lib/llm/api-key-support'
import { CATALOG_LOOKUP_TIMEOUT_MS } from '@/lib/llm/output-ceiling'
import { processSingleton } from '@/lib/utils/process-singleton'
import { describeToolReliability, observeToolReliability, type ToolReliabilitySummary } from '@/lib/llm/tool-reliability'
import { logger } from '@/lib/logger'
import { withTimeout } from '@/lib/promise-timeout'

/** The facts a structured source can settle. */
export type ModelFactField = 'maxContext' | 'maxTokens' | 'supportsTools' | 'supportsImages' | 'supportsThinking'

/** Where a value came from, shown beside it in the profile editor. */
export type ModelFactSourceKind =
  | 'observed'
  | 'provider-catalog'
  | 'plugin-table'
  | 'openrouter-public'
  | 'derived'
  | 'estimated'
  | 'default'

export interface ModelFactSource {
  kind: ModelFactSourceKind
  /** Human-readable source, e.g. "NanoGPT's model catalog" */
  label: string
}

export interface ModelFacts {
  maxContext?: number
  maxTokens?: number
  supportsTools?: boolean
  supportsImages?: boolean
  supportsThinking?: boolean
  /** One entry per field that is set above */
  sources: Partial<Record<ModelFactField, ModelFactSource>>
  /** Why the live catalog could not be read, when it was tried and failed */
  catalogError?: string
  /** What the route's own logs showed of native tool calls, when they were read */
  toolReliability?: ToolReliabilitySummary
}

export interface ModelFactsQuery {
  provider: string
  modelName: string
  /** Decrypted key for the profile's provider ('' when keyless or unknown) */
  apiKey: string
  baseUrl?: string
  /**
   * The connection profiles that reach this provider and model by this base
   * URL (`sameRouteProfileIds`). Their logs are the observed evidence; empty
   * or absent, nothing is observed.
   */
  routeProfileIds?: readonly string[]
}

const CATALOG_TTL_MS = 60 * 60 * 1000

interface CachedCatalog {
  models: ModelInfo[]
  fetchedAt: number
}

const catalogCache = processSingleton(
  'llm.modelCatalogCache',
  () => new Map<string, CachedCatalog>()
)

// A read in flight, by cache key: a second caller joins it rather than asking
// the provider again, and a read a caller stopped waiting for (a timeout) still
// lands in the cache when it finishes.
const catalogInflight = processSingleton(
  'llm.modelCatalogInflight',
  () => new Map<string, Promise<ModelInfo[] | null>>()
)

function cacheKey(provider: string, apiKey: string, baseUrl?: string): string {
  // Never hold a raw key in a map key; a short digest is enough to tell keys apart.
  const keyDigest = apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : 'nokey'
  return `${provider}|${baseUrl ?? ''}|${keyDigest}`
}

/** Drop every cached catalog (tests, and after a key change). */
export function clearModelCatalogCache(): void {
  catalogCache.clear()
  catalogInflight.clear()
}

/** Which catalog to read: a provider, reached with a key and base URL. */
export type ModelCatalogQuery = Pick<ModelFactsQuery, 'provider' | 'apiKey' | 'baseUrl'>

export interface ReadModelCatalogOptions {
  /**
   * Stop waiting after this long and throw. The read itself is not cancelled
   * (a plugin's `getModelCatalog` takes no signal); it finishes into the cache.
   */
  timeoutMs?: number
  /**
   * Serve a cached catalog only when it is younger than this (default: the
   * hour-long cache). A local server's catalog states the window it was
   * started with, which changes when the server is restarted (#444).
   */
  maxAgeMs?: number
}

/**
 * A provider plugin's live model catalog, cached for an hour per provider,
 * base URL and key: the one reader of `getProviderModelCatalog`. Null when the
 * plugin has no catalog; throws when the catalog cannot be read (or not
 * within `timeoutMs`). A failure is never cached.
 */
export async function readProviderModelCatalog(
  query: ModelCatalogQuery,
  options: ReadModelCatalogOptions = {}
): Promise<ModelInfo[] | null> {
  if (!hasModelCatalog(query.provider)) return null

  const key = cacheKey(query.provider, query.apiKey, query.baseUrl)
  const cached = catalogCache.get(key)
  const maxAge = Math.min(options.maxAgeMs ?? CATALOG_TTL_MS, CATALOG_TTL_MS)
  if (cached && Date.now() - cached.fetchedAt < maxAge) {
    logger.debug('[ModelCatalog] Live catalog served from cache', {
      provider: query.provider,
      models: cached.models.length,
    })
    return cached.models
  }

  let pending = catalogInflight.get(key)
  if (pending) {
    logger.debug('[ModelCatalog] Joining a live catalog read already in flight', { provider: query.provider })
  } else {
    pending = Promise.resolve()
      .then(() => getProviderModelCatalog(query.provider, query.apiKey, query.baseUrl))
      .then((models) => {
        if (models) {
          catalogCache.set(key, { models, fetchedAt: Date.now() })
          logger.debug('[ModelCatalog] Live catalog fetched', { provider: query.provider, models: models.length })
        }
        return models
      })
      .finally(() => {
        catalogInflight.delete(key)
      })
    catalogInflight.set(key, pending)
  }

  if (!options.timeoutMs) return pending
  return withTimeout(pending, options.timeoutMs, `Model catalog timed out after ${options.timeoutMs}ms`)
}

/**
 * The provider's own live-catalog entry for a model, or null when the plugin
 * has no catalog or the model is not in it. Shares the catalog cache above.
 * Throws when the catalog cannot be read.
 */
export async function lookupLiveModelEntry(
  query: ModelFactsQuery,
  options: ReadModelCatalogOptions = {}
): Promise<ModelInfo | null> {
  const live = await readProviderModelCatalog(query, options)
  if (!live) return null
  return findModelEntry(live, query.modelName) ?? null
}

/**
 * A model id without Ollama's default tag: `name:latest` is the model `name`.
 * Only `:latest` is dropped — `mistral:7b` is not `mistral`, and the two can
 * differ in what they support.
 */
function withoutLatestTag(id: string): string {
  return id.endsWith(':latest') ? id.slice(0, -':latest'.length) : id
}

/**
 * Find a model in a list by the id a profile names: exact, then
 * case-insensitive, then case-insensitive with `:latest` read as no tag
 * (`mistral` ≡ `mistral:latest`), then the part after a `vendor/` prefix when
 * exactly one entry has it.
 */
export function findModelEntry<T extends { id: string }>(models: readonly T[], modelName: string): T | undefined {
  const exact = models.find(m => m.id === modelName)
  if (exact) return exact

  const wanted = modelName.trim().toLowerCase()
  const folded = models.find(m => m.id.toLowerCase() === wanted)
  if (folded) return folded

  const wantedUntagged = withoutLatestTag(wanted)
  const untagged = models.find(m => withoutLatestTag(m.id.toLowerCase()) === wantedUntagged)
  if (untagged) return untagged

  const bare = (id: string) => {
    const lower = withoutLatestTag(id.toLowerCase())
    return lower.slice(lower.lastIndexOf('/') + 1)
  }
  const wantedBare = bare(wanted)
  const byBare = models.filter(m => bare(m.id) === wantedBare)
  return byBare.length === 1 ? byBare[0] : undefined
}

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

/** Fill each unset field of `facts` from `entry`, recording `source`. */
function absorb(
  facts: ModelFacts,
  entry: Partial<Record<ModelFactField, unknown>>,
  source: ModelFactSource,
  allowed: readonly ModelFactField[]
): void {
  for (const field of allowed) {
    if (facts[field] !== undefined) continue
    const raw = entry[field]
    if (raw === undefined || raw === null) continue
    if (field === 'maxContext' || field === 'maxTokens') {
      const n = positiveInt(raw)
      if (n === undefined) continue
      facts[field] = n
    } else {
      if (typeof raw !== 'boolean') continue
      facts[field] = raw
    }
    facts.sources[field] = source
  }
}

function fromModelInfo(info: ModelInfo): Partial<Record<ModelFactField, unknown>> {
  return {
    maxContext: info.contextWindow,
    maxTokens: info.maxOutputTokens,
    supportsTools: info.supportsTools,
    supportsImages: info.supportsImages,
    supportsThinking: info.supportsThinking,
  }
}

const ALL_FIELDS: readonly ModelFactField[] = [
  'maxContext',
  'maxTokens',
  'supportsTools',
  'supportsImages',
  'supportsThinking',
]

/**
 * Gather what the structured sources know about a model on a provider.
 * Never throws: a source that fails is skipped (a live-catalog failure is
 * reported in `catalogError`).
 */
export async function lookupModelFacts(query: ModelFactsQuery): Promise<ModelFacts> {
  const facts: ModelFacts = { sources: {} }
  const providerLabel = getProviderMetadata(query.provider)?.displayName ?? query.provider

  // 0. Observed tool reliability — decisive evidence only, `supportsTools` only.
  if (query.routeProfileIds && query.routeProfileIds.length > 0) {
    const observed = await observeToolReliability(query.routeProfileIds)
    facts.toolReliability = observed
    if (observed.verdict !== 'inconclusive') {
      facts.supportsTools = observed.verdict === 'reliable'
      facts.sources.supportsTools = { kind: 'observed', label: describeToolReliability(observed) }
    }
  }

  // 1. The provider's live catalog.
  try {
    const live = await readProviderModelCatalog(query)
    if (live) {
      const entry = findModelEntry(live, query.modelName)
      if (entry) {
        absorb(facts, fromModelInfo(entry), { kind: 'provider-catalog', label: `${providerLabel}'s model catalog` }, ALL_FIELDS)
      } else {
        logger.debug('[ModelCatalog] Model not in live catalog', {
          provider: query.provider,
          modelName: query.modelName,
          catalogSize: live.length,
        })
      }
    }
  } catch (error) {
    facts.catalogError = error instanceof Error ? error.message : String(error)
    logger.warn('[ModelCatalog] Live catalog unavailable', {
      provider: query.provider,
      error: facts.catalogError,
    })
  }

  // 2. The plugin's static table.
  const staticEntry = findModelEntry(getStaticModelInfo(query.provider), query.modelName)
  if (staticEntry) {
    absorb(facts, fromModelInfo(staticEntry), { kind: 'plugin-table', label: `the ${providerLabel} plugin's model table` }, ALL_FIELDS)
  }

  // 3. OpenRouter's public catalog — upstream limits; route capabilities only for OpenRouter itself.
  const needsUpstream = facts.maxContext === undefined || facts.maxTokens === undefined
    || (query.provider === 'OPENROUTER' && (facts.supportsTools === undefined || facts.supportsImages === undefined))
  if (needsUpstream) {
    try {
      const upstream = await findOpenRouterPublicModel(query.provider, query.modelName)
      if (upstream) {
        const allowed: ModelFactField[] = query.provider === 'OPENROUTER'
          ? ['maxContext', 'maxTokens', 'supportsTools', 'supportsImages']
          : ['maxContext', 'maxTokens']
        absorb(
          facts,
          {
            maxContext: upstream.contextLength,
            maxTokens: upstream.maxCompletionTokens,
            supportsTools: upstream.supportsTools,
            supportsImages: upstream.supportsVision,
          },
          { kind: 'openrouter-public', label: `OpenRouter's public catalog (${upstream.modelId})` },
          allowed
        )
      }
    } catch (error) {
      logger.debug('[ModelCatalog] OpenRouter public lookup failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  logger.debug('[ModelCatalog] Facts gathered', {
    provider: query.provider,
    modelName: query.modelName,
    known: Object.keys(facts.sources),
    catalogError: facts.catalogError,
    toolReliability: facts.toolReliability?.verdict,
  })
  return facts
}

// ============================================================================
// Turn-time native tool support
// ============================================================================

/**
 * How long a provider's refusal of native tools is remembered for a route.
 * The same hour the live catalog is cached for: long enough that a refusing
 * model is not sent native tools turn after turn, short enough that a model
 * pulled again with tool support (or a server upgraded) is tried again.
 */
export const NATIVE_TOOL_REFUSAL_TTL_MS = 60 * 60 * 1000

/** A route that refused native tools: provider, base URL and model. */
export interface NativeToolRoute {
  provider: string
  modelName: string
  baseUrl?: string | null
}

// Route key → when the refusal expires. Process-wide: a refusal learned by a
// turn in one bundle must be read by the next turn in any other.
const nativeToolRefusals = processSingleton(
  'llm.nativeToolRefusals',
  () => new Map<string, number>()
)

function refusalKey(route: NativeToolRoute): string {
  // The model as `findModelEntry` reads it: case-folded, `:latest` as no tag.
  const model = withoutLatestTag(route.modelName.trim().toLowerCase())
  return `${route.provider}|${(route.baseUrl ?? '').trim()}|${model}`
}

/**
 * Remember, for {@link NATIVE_TOOL_REFUSAL_TTL_MS}, that this route refused a
 * request carrying native tools. Read by {@link resolveNativeToolSupport}, so
 * the route's next turn sends text tools first.
 */
export function recordNativeToolRefusal(route: NativeToolRoute): void {
  const expiresAt = Date.now() + NATIVE_TOOL_REFUSAL_TTL_MS
  nativeToolRefusals.set(refusalKey(route), expiresAt)
  logger.info('[ModelCatalog] Route refused native tools; text tools for the next hour', {
    provider: route.provider,
    modelName: route.modelName,
    baseUrl: route.baseUrl ?? undefined,
    expiresAt: new Date(expiresAt).toISOString(),
  })
}

/** Whether this route refused native tools within the last hour. */
export function hasLearnedNativeToolRefusal(route: NativeToolRoute): boolean {
  const key = refusalKey(route)
  const expiresAt = nativeToolRefusals.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() >= expiresAt) {
    nativeToolRefusals.delete(key)
    logger.debug('[ModelCatalog] Learned native-tool refusal expired', {
      provider: route.provider,
      modelName: route.modelName,
    })
    return false
  }
  return true
}

/** Forget every learned refusal (tests). */
export function clearNativeToolRefusals(): void {
  nativeToolRefusals.clear()
}

/** What a turn knows about a route before deciding native or text tools. */
export interface NativeToolSupportQuery extends NativeToolRoute {
  userId: string
  /**
   * Decrypted key for the profile's provider. Without one, the live catalog
   * is read only for a provider that needs no key.
   */
  apiKey?: string
  /** The profile's Tool format (`pseudoToolMode`). */
  pseudoToolMode?: string | null
}

/** Which step of the order answered. */
export type NativeToolSupportSource =
  | 'profile'
  | 'learned-refusal'
  | 'provider-catalog'
  | 'plugin-table'
  | 'openrouter-cache'
  | 'fallback-table'
  | 'default'

export interface NativeToolSupport {
  supportsNativeTools: boolean
  source: NativeToolSupportSource
}

/**
 * Whether a turn should send this route native tools. The order, first
 * answer wins:
 *
 * 1. The profile: a Tool format of Simple JSON or Text-block asks for no
 *    native tools, so nothing else is consulted.
 * 2. A refusal learned in the last hour (`recordNativeToolRefusal`).
 * 3. The provider's live catalog (`lookupLiveModelEntry`), bounded by
 *    `CATALOG_LOOKUP_TIMEOUT_MS`; read only with a key or for a keyless
 *    provider.
 * 4. The plugin's static model table.
 * 5. The OpenRouter pricing cache (OpenRouter only).
 * 6. The host's `FALLBACK_PRICING` table (exact id).
 * 7. Native.
 *
 * The LLM logs' observed reliability is not read here: that costs a read of
 * up to 50 log rows on every turn, and the learned refusal stands in for it.
 * Auto-Configure still reads it (`lookupModelFacts`). Never throws.
 */
export async function resolveNativeToolSupport(query: NativeToolSupportQuery): Promise<NativeToolSupport> {
  const answer = (supportsNativeTools: boolean, source: NativeToolSupportSource): NativeToolSupport => {
    logger.debug('[ModelCatalog] Native tool support resolved', {
      provider: query.provider,
      modelName: query.modelName,
      supportsNativeTools,
      source,
    })
    return { supportsNativeTools, source }
  }

  // 1. The profile.
  if (query.pseudoToolMode === 'simple-json' || query.pseudoToolMode === 'text-block') {
    return answer(false, 'profile')
  }

  // 2. A learned refusal.
  if (hasLearnedNativeToolRefusal(query)) {
    return answer(false, 'learned-refusal')
  }

  // 3. The provider's live catalog.
  const apiKey = query.apiKey ?? ''
  const keyless = !providerRequiresApiKey(getConfigRequirements(query.provider))
  if (hasModelCatalog(query.provider) && (apiKey || keyless)) {
    try {
      const entry = await lookupLiveModelEntry(
        { provider: query.provider, modelName: query.modelName, apiKey, baseUrl: query.baseUrl ?? undefined },
        { timeoutMs: CATALOG_LOOKUP_TIMEOUT_MS },
      )
      if (typeof entry?.supportsTools === 'boolean') {
        return answer(entry.supportsTools, 'provider-catalog')
      }
    } catch (error) {
      logger.debug('[ModelCatalog] Live catalog unavailable for the tool decision; going on without it', {
        provider: query.provider,
        modelName: query.modelName,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // 4. The plugin's static table.
  try {
    const staticEntry = findModelEntry(getStaticModelInfo(query.provider), query.modelName)
    if (typeof staticEntry?.supportsTools === 'boolean') {
      return answer(staticEntry.supportsTools, 'plugin-table')
    }
  } catch (error) {
    logger.debug('[ModelCatalog] Plugin model table unavailable for the tool decision', {
      provider: query.provider,
      error: error instanceof Error ? error.message : String(error),
    })
  }

  // 5. OpenRouter's pricing cache.
  if (query.provider === 'OPENROUTER') {
    try {
      const cache = await getPricingCache(query.userId)
      const model = cache.providers[query.provider]?.models?.find(m => m.modelId === query.modelName)
      if (model) {
        return answer(model.supportsTools ?? true, 'openrouter-cache')
      }
    } catch (error) {
      logger.warn('[ModelCatalog] OpenRouter pricing cache unavailable for the tool decision', {
        modelName: query.modelName,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    return answer(true, 'default')
  }

  // 6. The host's fallback table.
  const fallback = FALLBACK_PRICING[query.provider as Provider]?.find(m => m.modelId === query.modelName)
  if (fallback) {
    return answer(fallback.supportsTools ?? true, 'fallback-table')
  }

  // 7. Native.
  return answer(true, 'default')
}
