/**
 * Model Pricing Fetcher
 * Sprint 2.1: Fetch pricing data from providers on startup
 *
 * This module queries each configured provider for their available models
 * and pricing information, caching the results for cost-aware model selection.
 */

import { Provider, ConnectionProfile } from '@/lib/schemas/types'
import { isKeySwitchedOff } from '@/lib/profiles/resolve-api-key'
import { getRepositories } from '@/lib/repositories/factory'
import { hasModelCatalog } from '@/lib/plugins/provider-registry'
import { readProviderModelCatalog } from '@/lib/llm/model-catalog'

import { logger } from '@/lib/logger'
import { isLocalProvider } from '@/lib/llm/local-providers'
import {
  ModelPricing,
  PricingCache,
  FALLBACK_PRICING,
  sortByCost,
  parseOpenRouterPricing,
} from './pricing'
import { getErrorMessage, toError } from '@/lib/error-utils'

// Cache TTL: 24 hours
const CACHE_TTL_MS = 24 * 60 * 60 * 1000

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

// Fail-fast timeout for both OpenRouter price fetches (the public catalog and
// an OpenRouter profile's own key). Cost estimation sits on the critical path
// of message finalization, so we can't afford to wait on Node's default socket
// behavior when openrouter.ai is slow or unreachable.
const OPENROUTER_FETCH_TIMEOUT_MS = 3000

// Negative-cache TTL: skip retries for 5 minutes after a failure so repeated
// cost estimates don't each pay the timeout when openrouter.ai is down.
const OPENROUTER_NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000

// Fail-fast timeout for a plugin's live model catalog, for the same reason.
const PROVIDER_CATALOG_TIMEOUT_MS = 5000

// How soon a provider whose catalog could not be read is asked again: short,
// so one outage does not cost that provider a day of prices. Only that
// provider is retried; every other provider's prices keep the full lifetime.
const PARTIAL_CACHE_TTL_MS = 5 * 60 * 1000

// In-memory cache
let pricingCache: PricingCache | null = null

// When the in-memory cache goes stale (epoch ms)
let pricingCacheExpiresAt = 0

// Providers whose live catalog could not be read at the last refresh, and
// when to ask them again (epoch ms). Only they are retried early.
let catalogRetry: { providers: Set<Provider>; at: number } | null = null

// OpenRouter public pricing cache (no auth required)
let openRouterPublicCache: {
  models: ModelPricing[]
  fetchedAt: number
} | null = null

// Timestamp of the last failed public-pricing fetch (for negative caching)
let openRouterPublicFetchFailureAt: number | null = null

/**
 * Mapping from Quilltap provider names to OpenRouter provider slugs
 * Used to look up pricing for non-OpenRouter providers via OpenRouter's public API
 */
const PROVIDER_TO_OPENROUTER_SLUG: Partial<Record<Provider, string>> = {
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  GOOGLE: 'google',
  GROK: 'x-ai',
  // OPENROUTER: not needed - already uses OpenRouter format
  // OLLAMA: not applicable - local/free
  // OPENAI_COMPATIBLE: not applicable - unknown provider
}

/**
 * Read OpenRouter's model list (`GET /api/v1/models`) as prices. With an API
 * key the request carries it; without one it is the public catalog. Bounded
 * by OPENROUTER_FETCH_TIMEOUT_MS; throws on a network error, a timeout or an
 * HTTP error.
 */
async function requestOpenRouterModels(apiKey?: string): Promise<ModelPricing[]> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  logger.debug('Fetching OpenRouter model prices', {
    context: 'requestOpenRouterModels',
    authenticated: !!apiKey,
    timeoutMs: OPENROUTER_FETCH_TIMEOUT_MS,
  })
  const response = await fetch(OPENROUTER_MODELS_URL, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(OPENROUTER_FETCH_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw new Error(`OpenRouter API error: ${response.status}`)
  }

  const data = await response.json()
  const models: ModelPricing[] = []

  for (const model of data.data || []) {
    models.push({
      modelId: model.id,
      provider: 'OPENROUTER', // All models stored as OPENROUTER provider
      name: model.name || model.id,
      ...parseOpenRouterPricing(model.pricing),
      contextLength: model.context_length ?? null,
      maxCompletionTokens: model.top_provider?.max_completion_tokens ?? null,
      supportsVision: model.architecture?.modality?.includes('image') || false,
      supportsTools: Array.isArray(model.supported_parameters) &&
        model.supported_parameters.some((p: string) => p === 'tools' || p === 'tool_choice'),
      fetchedAt: new Date().toISOString(),
    })
  }
  return models
}

/**
 * Fetch pricing from OpenRouter's public API (no authentication required)
 * This provides pricing data for models from all major providers
 */
async function fetchOpenRouterPublicPricing(): Promise<ModelPricing[]> {
  try {
    const models = await requestOpenRouterModels()
    openRouterPublicFetchFailureAt = null
    return models
  } catch (error) {
    openRouterPublicFetchFailureAt = Date.now()
    logger.error('Failed to fetch OpenRouter public pricing',
      { context: 'fetchOpenRouterPublicPricing' },
      toError(error)
    )
    return []
  }
}

/**
 * Get cached OpenRouter public pricing, refreshing if stale
 */
async function getOpenRouterPublicPricing(): Promise<ModelPricing[]> {
  // Check if cache is fresh
  if (openRouterPublicCache) {
    const cacheAge = Date.now() - openRouterPublicCache.fetchedAt
    if (cacheAge < CACHE_TTL_MS) {
      return openRouterPublicCache.models
    }
  }

  // Negative cache: after a recent failure, skip the fetch entirely so we
  // don't pay the timeout again on every cost estimate while openrouter.ai
  // is down.
  if (openRouterPublicFetchFailureAt !== null) {
    const failureAge = Date.now() - openRouterPublicFetchFailureAt
    if (failureAge < OPENROUTER_NEGATIVE_CACHE_TTL_MS) {
      return []
    }
  }

  // Fetch and cache
  const models = await fetchOpenRouterPublicPricing()
  if (models.length > 0) {
    openRouterPublicCache = {
      models,
      fetchedAt: Date.now(),
    }
  }

  return models
}

/**
 * Look up pricing for a model from any provider using OpenRouter's public data
 *
 * @param provider The Quilltap provider (OPENAI, ANTHROPIC, etc.)
 * @param modelId The model ID as used by the provider (e.g., 'gpt-5-nano')
 * @returns ModelPricing if found, null otherwise
 */
export async function getOpenRouterPricingForModel(
  provider: Provider,
  modelId: string
): Promise<ModelPricing | null> {
  // Get the OpenRouter slug for this provider
  const openRouterSlug = PROVIDER_TO_OPENROUTER_SLUG[provider]
  if (!openRouterSlug) {

    return null
  }

  // Get cached OpenRouter pricing
  const models = await getOpenRouterPublicPricing()
  if (models.length === 0) {
    return null
  }

  // Build the expected OpenRouter model ID
  const openRouterModelId = `${openRouterSlug}/${modelId}`

  // Try exact match first
  let match = models.find(m => m.modelId === openRouterModelId)
  if (match) {

    return match
  }

  // Try fuzzy matching - model might have version suffix or prefix differences
  // e.g., 'gpt-4o-2024-11-20' should match 'openai/gpt-4o'
  match = models.find(m => {
    if (!m.modelId.startsWith(`${openRouterSlug}/`)) return false
    const openRouterModelName = m.modelId.slice(openRouterSlug.length + 1)
    return modelId.includes(openRouterModelName) || openRouterModelName.includes(modelId)
  })

  if (match) {

    return match
  }

  return null
}

/**
 * Find a model in OpenRouter's public catalog by the id a profile uses.
 *
 * Unlike `getOpenRouterPricingForModel`, this also answers for providers with
 * no OpenRouter slug (aggregators such as NanoGPT, OpenAI-compatible
 * endpoints), whose model ids are often already `vendor/model`, and it never
 * matches by substring: an exact id first, then a unique match on the
 * normalised bare name (`normalizeModelKey`). The entry
 * describes the upstream model as OpenRouter serves it, so a caller must not
 * read its tool support as true of another provider's route.
 *
 * Returns null when nothing matches or the catalog is unreachable.
 */
export async function findOpenRouterPublicModel(
  provider: Provider | string,
  modelId: string
): Promise<ModelPricing | null> {
  // Not getOpenRouterPricingForModel: its substring match is fine for a price
  // estimate but would hand "claude-sonnet-4-6" the limits of "claude-sonnet-4".
  const slug = PROVIDER_TO_OPENROUTER_SLUG[provider as Provider]
  const models = await getOpenRouterPublicPricing()
  if (models.length === 0) return null

  const wanted = modelId.trim().toLowerCase()
  const exact = models.find(m => {
    const id = m.modelId.toLowerCase()
    return id === wanted || (!!slug && id === `${slug}/${wanted}`)
  })
  if (exact) return exact

  // Then by normalised bare name ("claude-sonnet-4-6" ~ "anthropic/claude-sonnet-4.6"),
  // within the provider's own vendor prefix when it has one.
  const wantedKey = normalizeModelKey(wanted)
  const pool = slug ? models.filter(m => m.modelId.startsWith(`${slug}/`)) : models
  const byKey = pool.filter(m => normalizeModelKey(m.modelId) === wantedKey)
  if (byKey.length === 1) return byKey[0]
  if (byKey.length > 1) {
    logger.debug('[OpenRouterPublic] Ambiguous model name; not guessing', {
      modelId,
      candidates: byKey.map(m => m.modelId),
    })
  }
  return null
}

/**
 * The other models of the same maker in OpenRouter's public catalog: every
 * entry sharing the `vendor/` prefix of `model` (an entry
 * `findOpenRouterPublicModel` returned), without `model` itself. This is the
 * maker's own range, whichever provider a profile reaches the model by, which
 * is what places one model's price beside its siblings'. Empty when the id
 * has no vendor prefix or the catalog is unreachable.
 */
export async function findOpenRouterPublicSiblings(model: ModelPricing): Promise<ModelPricing[]> {
  const slash = model.modelId.indexOf('/')
  if (slash <= 0) return []
  const prefix = model.modelId.slice(0, slash + 1).toLowerCase()
  const models = await getOpenRouterPublicPricing()
  return models.filter(m => m.modelId !== model.modelId && m.modelId.toLowerCase().startsWith(prefix))
}

/**
 * A model id reduced for loose comparison: the part after any `vendor/`,
 * lower-cased, with `.`, `_` and `:` read as `-` and a trailing date stamp
 * (`-20250929`, `-2024-11-20`) dropped.
 */
export function normalizeModelKey(modelId: string): string {
  const bare = modelId.toLowerCase().slice(modelId.lastIndexOf('/') + 1)
  return bare
    .replace(/[._:]/g, '-')
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '')
}

/**
 * Get unique providers from connection profiles
 */
function getUniqueProviders(profiles: ConnectionProfile[]): Provider[] {
  const providers = new Set<Provider>()
  for (const profile of profiles) {
    providers.add(profile.provider)
  }
  return Array.from(providers)
}

/**
 * Fetch pricing for an OpenRouter profile with its own key: the same request
 * as the public catalog, carrying the key. Empty on any failure, and then
 * `onFailure` is called so the caller can retry sooner than the usual cache
 * lifetime (#539).
 */
async function fetchOpenRouterPricing(apiKey: string, onFailure?: () => void): Promise<ModelPricing[]> {
  try {
    return sortByCost(await requestOpenRouterModels(apiKey))
  } catch (error) {
    onFailure?.()
    logger.error('Failed to fetch OpenRouter pricing', { context: 'fetchOpenRouterPricing' }, toError(error))
    return []
  }
}

/** The stored key's value, or null when the key is gone or switched off. */
async function readUsableKey(apiKeyId: string): Promise<string | null> {
  const row = await getRepositories().connections.findApiKeyById(apiKeyId)
  return row && !isKeySwitchedOff(row) ? row.key_value : null
}

/**
 * The key and address to read a provider's prices with: the first of its
 * profiles whose key is there and switched on. A local provider needs no key,
 * so when none has one its first profile is asked without.
 */
async function getApiKeyForProvider(
  provider: Provider,
  profiles: ConnectionProfile[]
): Promise<{ apiKey: string; baseUrl?: string } | null> {
  const local = isLocalProvider(provider)
  const candidates = profiles.filter(p => p.provider === provider && (p.apiKeyId || local))
  for (const profile of candidates) {
    const apiKey = profile.apiKeyId ? await readUsableKey(profile.apiKeyId) : ''
    if (apiKey !== null) return { apiKey, baseUrl: profile.baseUrl || undefined }
    logger.debug('Passed over a profile whose API key is gone or switched off', { context: 'getApiKeyForProvider', provider, profileId: profile.id })
  }
  return local && candidates.length > 0 ? { apiKey: '', baseUrl: candidates[0].baseUrl || undefined } : null
}

/**
 * Prices from a provider plugin's live model catalog (`getModelCatalog`), for
 * the models whose entries state one. A local provider's models are priced at
 * zero whether or not the catalog says so. Empty when the plugin's catalog
 * carries no prices or no profile has a key for it; throws when the catalog
 * cannot be read in time.
 */
async function fetchProviderCatalogPricing(
  provider: Provider,
  profiles: ConnectionProfile[]
): Promise<ModelPricing[]> {
  const local = isLocalProvider(provider)
  const creds = await getApiKeyForProvider(provider, profiles)
  if (!creds || (!creds.apiKey && !local)) return []

  const catalog = await readProviderModelCatalog(
    { provider, apiKey: creds.apiKey, baseUrl: creds.baseUrl },
    { timeoutMs: PROVIDER_CATALOG_TIMEOUT_MS }
  )

  const fetchedAt = new Date().toISOString()
  const models: ModelPricing[] = []
  for (const model of catalog ?? []) {
    const pricing = model.pricing ?? (local ? { input: 0, output: 0 } : undefined)
    if (!pricing) continue
    models.push({
      modelId: model.id,
      provider,
      name: model.name || model.id,
      promptCostPer1M: pricing.input,
      completionCostPer1M: pricing.output,
      contextLength: model.contextWindow ?? null,
      maxCompletionTokens: model.maxOutputTokens ?? null,
      supportsVision: model.supportsImages,
      supportsTools: model.supportsTools,
      fetchedAt,
    })
  }
  logger.debug('Read pricing from provider model catalog', {
    context: 'fetchProviderCatalogPricing',
    provider,
    catalogModels: catalog?.length ?? 0,
    pricedModels: models.length,
  })
  return models
}

/**
 * Fetch pricing data for a specific provider. `onCatalogFailure` is called
 * when the provider's live catalog (or OpenRouter's keyed model list) could
 * not be read, so the caller can retry sooner than the usual cache lifetime.
 */
async function fetchProviderPricing(
  provider: Provider,
  profiles: ConnectionProfile[],
  onCatalogFailure?: () => void
): Promise<ModelPricing[]> {
  // OpenRouter has API pricing
  if (provider === 'OPENROUTER') {
    const creds = await getApiKeyForProvider(provider, profiles)
    if (creds?.apiKey) {
      return fetchOpenRouterPricing(creds.apiKey, onCatalogFailure)
    }
    return []
  }

  // A plugin whose live model catalog states prices (NanoGPT) is priced from
  // it, and so is a local provider's (Ollama, llama.cpp), at zero.
  if (hasModelCatalog(provider)) {
    try {
      const models = await fetchProviderCatalogPricing(provider, profiles)
      if (models.length > 0) return models
    } catch (error) {
      onCatalogFailure?.()
      logger.warn('Failed to read pricing from provider model catalog', {
        context: 'fetchProviderPricing',
        provider,
        error: getErrorMessage(error),
      })
    }
  }

  // Other providers use fallback pricing data: their APIs do not expose pricing
  return FALLBACK_PRICING[provider] || []
}

/**
 * Fetch each provider's prices in parallel. `failed` names the providers
 * whose live catalog could not be read.
 */
async function fetchPricingFor(
  providers: Provider[],
  profiles: ConnectionProfile[]
): Promise<{ results: Array<{ provider: Provider; models: ModelPricing[] }>; failed: Provider[] }> {
  const failed: Provider[] = []
  const results = await Promise.all(providers.map(async provider => {
    const models = await fetchProviderPricing(provider, profiles, () => { failed.push(provider) })
    return { provider, models }
  }))
  return { results, failed }
}

/** Write fetched prices (or the fallback table) into a cache. */
function storePricing(cache: PricingCache, results: Array<{ provider: Provider; models: ModelPricing[] }>): void {
  for (const { provider, models } of results) {
    if (models.length > 0) {
      cache.providers[provider] = {
        fetchedAt: new Date().toISOString(),
        models,
      }
    } else if (FALLBACK_PRICING[provider]?.length > 0) {
      // Use fallback if fetch failed
      cache.providers[provider] = {
        fetchedAt: new Date().toISOString(),
        models: FALLBACK_PRICING[provider],
      }
    } else {
      delete cache.providers[provider]
    }
  }
}

/** Ask again soon for the providers whose catalog failed; null when none did. */
function scheduleCatalogRetry(failed: Provider[]): void {
  catalogRetry = failed.length > 0
    ? { providers: new Set(failed), at: Date.now() + PARTIAL_CACHE_TTL_MS }
    : null
}

/**
 * Refresh pricing cache for all configured providers
 */
async function refreshPricingCache(): Promise<PricingCache> {
  const repos = getRepositories()
  const profiles = await repos.connections.findAll()

  // Get unique providers from profiles
  const providers = getUniqueProviders(profiles)

  const cache: PricingCache = {
    version: 1,
    updatedAt: new Date().toISOString(),
    providers: {},
  }

  const { results, failed } = await fetchPricingFor(providers, profiles)
  storePricing(cache, results)

  // Update in-memory cache. A provider whose catalog failed is retried on its
  // own after a few minutes; the rest keep their prices for the full day.
  pricingCache = cache
  pricingCacheExpiresAt = Date.now() + CACHE_TTL_MS
  scheduleCatalogRetry(failed)

  logger.info(
    'Refreshed pricing cache',
    { context: 'refreshPricingCache', providersCount: Object.keys(cache.providers).length, catalogFailures: failed }
  )

  return cache
}

/**
 * Read again the prices of the providers whose catalog failed at the last
 * refresh, leaving every other provider's entry (and the cache's lifetime)
 * alone.
 */
async function retryFailedCatalogs(cache: PricingCache): Promise<PricingCache> {
  const retry = catalogRetry
  if (!retry) return cache
  // Cleared first so concurrent readers do not retry the same providers too.
  catalogRetry = null
  const profiles = await getRepositories().connections.findAll()
  const providers = getUniqueProviders(profiles).filter(provider => retry.providers.has(provider))
  const { results, failed } = await fetchPricingFor(providers, profiles)
  storePricing(cache, results)
  cache.updatedAt = new Date().toISOString()
  scheduleCatalogRetry(failed)
  logger.debug('Retried failed provider catalogs for pricing', {
    context: 'retryFailedCatalogs',
    retried: providers,
    stillFailing: failed,
  })
  return cache
}

/**
 * Get cached pricing data, refreshing if stale
 */
export async function getPricingCache(): Promise<PricingCache> {
  // Check if cache is fresh
  if (pricingCache && Date.now() < pricingCacheExpiresAt) {
    if (catalogRetry && Date.now() >= catalogRetry.at) {
      return retryFailedCatalogs(pricingCache)
    }
    return pricingCache
  }

  // Refresh cache
  return refreshPricingCache()
}

/**
 * Get pricing for a specific provider
 */
export async function getProviderPricing(
  provider: Provider
): Promise<ModelPricing[]> {
  const cache = await getPricingCache()
  return cache.providers[provider]?.models || FALLBACK_PRICING[provider] || []
}

/**
 * Get pricing for a specific model
 */
export async function getModelPricing(
  provider: Provider,
  modelId: string
): Promise<ModelPricing | null> {
  const models = await getProviderPricing(provider)
  return models.find(m => m.modelId === modelId) || null
}

