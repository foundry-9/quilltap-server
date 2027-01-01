/**
 * Auto-Configure Service
 *
 * Fills in a connection profile's settings for a provider and model, taking
 * known quantities from structured sources first and asking an LLM only for
 * what those cannot answer.
 *
 * Flow:
 * 1. Gather facts from `lookupModelFacts` (`lib/llm/model-catalog.ts`): what
 *    the route's own logs show of native tool calls (observed reliability),
 *    the provider's live catalog, the plugin's model table, OpenRouter's
 *    public catalog. These settle context, output, tool and image support
 *    where stated, and are never overruled by the LLM. When native tools are
 *    observed to fail, the result recommends Simple JSON.
 * 2. Web-search (when configured) for whatever the facts leave open — limits
 *    only if unknown, sampling settings always — by the upstream model's name.
 * 3. Ask the default (high-capability) LLM for the rest; a cheap LLM repairs
 *    unparseable JSON.
 * 4. Merge, derive the model class from the final limits, and report the
 *    source of every field.
 *
 * @module services/auto-configure
 */

import { executeWebSearchTool, formatWebSearchResults } from '@/lib/tools/handlers/web-search-handler'
import { withReasoningHeadroom } from '@/lib/llm/reasoning-headroom'
import { isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'
import { createLLMProvider } from '@/lib/llm'
import { parseLLMJson } from '@/lib/llm/llm-json'
import { getCheapLLMProvider, profileParams } from '@/lib/llm/cheap-llm'
import { deriveModelClass } from '@/lib/llm/model-classes'
import { MODEL_CAPABILITIES, compareProfileStrength, parseModelCapability } from '@/lib/llm/model-capability'
import { lookupModelFacts, type ModelFacts, type ModelFactSource } from '@/lib/llm/model-catalog'
import { STARTING_SAMPLING, resolveSamplingParams } from '@/lib/llm/sampling-params'
import { sameRouteProfileIds } from '@/lib/llm/tool-reliability'
import { getProviderMetadata } from '@/lib/plugins/provider-registry'
import { findOpenRouterPublicModel, findOpenRouterPublicSiblings } from '@/lib/llm/pricing-fetcher'
import { requiresApiKey } from '@/lib/plugins/provider-validation'
import { resolveProviderTarget } from '@/lib/plugins/provider-target'
import { getRepositories } from '@/lib/repositories/factory'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { logger } from '@/lib/logger'
import type { LLMMessage } from '@/lib/llm/base'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { ModelCapability } from '@/lib/schemas/profile.types'
import { getErrorMessage } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import type { AutoConfigureField, AutoConfigureKeptSetting, AutoConfigureResult } from '@/lib/services/auto-configure.types'

export type { AutoConfigureField, AutoConfigureKeptSetting, AutoConfigureResult }

/**
 * What to configure: the profile's provider and model, plus the route it
 * reaches them by (base URL and key), which decides what its catalog says.
 */
export interface AutoConfigureTarget {
  provider: string
  modelName: string
  baseUrl?: string | null
  apiKeyId?: string | null
}

/** The LLM's half of the answer, before facts are laid over it. */
interface EstimatedSettings {
  maxContext: number
  maxTokens: number
  temperature: number
  topP: number
  isDangerousCompatible: boolean
  /** null when the answer named none of the levels */
  capability: ModelCapability | null
}

const ESTIMATED: ModelFactSource = { kind: 'estimated', label: 'estimated from web search and model knowledge' }
const DEFAULTED: ModelFactSource = { kind: 'default', label: 'default (nothing better was available)' }
const DERIVED: ModelFactSource = { kind: 'derived', label: 'derived from the context and output limits' }
const CAPABILITY_JUDGED: ModelFactSource = { kind: 'estimated', label: "the analysis model's judgment of where this model sits in its maker's range" }
const CAPABILITY_UNDECIDED: ModelFactSource = { kind: 'default', label: 'not stated; the analysis model could not tell, so the profile keeps what it has' }
const CAPABILITY_UNASKED: ModelFactSource = { kind: 'default', label: 'not stated; no model answered, so the profile keeps what it has' }

/** An output limit above this share of the context window leaves no room for a prompt. */
export const NEAR_WINDOW_OUTPUT_SHARE = 0.9
/** The share of the window such a limit is lowered to. */
export const LOWERED_OUTPUT_SHARE = 0.5

/**
 * The Max Tokens to write for a model's limits. A catalog can give an output
 * limit that is nearly the whole context window (262,134 of 262,144); sent as
 * `max_tokens`, that leaves no room for the prompt on a route that counts
 * input and output against one window. Such a limit is lowered to half the
 * window; any other limit is returned as it is.
 */
export function practicalMaxTokens(maxContext: number, maxTokens: number): number {
  if (maxTokens <= maxContext * NEAR_WINDOW_OUTPUT_SHARE) return maxTokens
  return Math.max(1, Math.floor(maxContext * LOWERED_OUTPUT_SHARE))
}

/**
 * The upstream model's name for searching: an aggregator's `vendor/model`
 * id names the vendor itself; a direct provider's bare id is qualified by
 * the provider's name.
 */
function searchSubject(provider: string, modelName: string): string {
  if (modelName.includes('/')) {
    return modelName.replace(/\//g, ' ').replace(/:/g, ' ').trim()
  }
  const displayName = getProviderMetadata(provider)?.displayName ?? provider
  return `${displayName} ${modelName}`
}

function describeKnownFacts(facts: ModelFacts): string {
  const lines: string[] = []
  if (facts.maxContext !== undefined) lines.push(`- maxContext: ${facts.maxContext} (from ${facts.sources.maxContext?.label})`)
  if (facts.maxTokens !== undefined) lines.push(`- maxTokens: ${facts.maxTokens} (from ${facts.sources.maxTokens?.label})`)
  return lines.length > 0 ? lines.join('\n') : '(none — estimate every field)'
}

/** How many sibling prices the analysis is shown: the dearest half and the cheapest half. */
const PRICE_SIBLING_LIMIT = 12

/**
 * What this model costs next to the provider's other models, for judging its
 * capability: no catalog states how capable a model is, but a maker prices
 * its strongest line highest. Read from OpenRouter's public catalog, the same
 * door the model's limits come by, so the range is the maker's own whichever
 * provider the profile uses. Null when the model is not listed there (a local
 * model, an unlisted one) or the catalog cannot be read; the judgment then
 * rests on the model's name and the analyst's knowledge.
 */
async function describePricing(provider: string, modelName: string): Promise<string | null> {
  try {
    const own = await findOpenRouterPublicModel(provider, modelName)
    if (!own) return null
    const dollars = (n: number) => '$' + n.toFixed(2)
    const line = (m: { modelId: string; promptCostPer1M: number; completionCostPer1M: number }) =>
      `- ${m.modelId}: ${dollars(m.promptCostPer1M)} input, ${dollars(m.completionCostPer1M)} output`
    // A listing with a `:suffix` (`:batch`, `:free`, `:extended`) is the same
    // model sold another way; it would crowd the list and skew the count.
    const siblings = (await findOpenRouterPublicSiblings(own))
      .filter(m => m.completionCostPer1M > 0 && !m.modelId.includes(':'))
      .sort((a, b) => b.completionCostPer1M - a.completionCostPer1M)
    const lines = ['This model, per million tokens:', line(own)]
    if (siblings.length === 0) return lines.join('\n')

    // Where the model stands in the range says more than any one neighbour.
    const dearer = siblings.filter(m => m.completionCostPer1M > own.completionCostPer1M).length
    const cheaper = siblings.filter(m => m.completionCostPer1M < own.completionCostPer1M).length
    lines.push(
      `By output price, ${dearer} of the same maker's ${siblings.length} other listed models cost more than this one and ${cheaper} cost less.`
    )
    // The dearest and the cheapest are what mark out the range.
    const half = PRICE_SIBLING_LIMIT / 2
    const shown = siblings.length <= PRICE_SIBLING_LIMIT
      ? siblings
      : [...siblings.slice(0, half), ...siblings.slice(-half)]
    lines.push(
      siblings.length <= PRICE_SIBLING_LIMIT
        ? 'Those models, dearest first:'
        : `The ${half} dearest and the ${half} cheapest of them, dearest first:`,
      ...shown.map(line)
    )
    return lines.join('\n')
  } catch (error) {
    logger.debug('[Auto-Configure] No price list for judging capability', {
      provider,
      modelName,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Build the system prompt for the analysis LLM
 */
function buildSystemPrompt(): string {
  return `You are an AI model specifications analyst. Given web search results about an LLM model, you extract precise technical specifications and recommend optimal settings.

You MUST respond with a single JSON object and nothing else. No markdown, no explanation, no code fences. Just the raw JSON object.

The JSON object must have exactly these fields:
{
  "maxContext": <number - maximum context window in tokens>,
  "maxTokens": <number - maximum output/completion tokens>,
  "temperature": <number - recommended temperature between 0 and 2, optimized for creative writing and roleplay>,
  "topP": <number - recommended top_p between 0 and 1, optimized for creative writing and roleplay>,
  "isDangerousCompatible": <boolean - true if the model is known to be uncensored, unmoderated, or explicitly designed without content filters>,
  "capability": <string - exactly one of ${MODEL_CAPABILITIES.map(level => `"${level.name}"`).join(', ')}, or null if you cannot tell>
}

"capability" is how capable the model is, not how large its context window is:
${MODEL_CAPABILITIES.map(level => `- "${level.name}": ${level.description}`).join('\n')}
Judge it by where the model sits in its maker's own current range, and by its price next to its siblings when prices are given: a model priced near the bottom of its maker's range is "light" and one near the top is "flagship", whatever generation it belongs to. A large context window does not make a model a flagship, and neither does being new.

Some fields may be given to you as known facts, read from the provider's own catalog. Repeat those values exactly; do not second-guess them.

The model may be reached through an aggregator or a router (the "Provider" below) rather than its maker. Specifications in search results usually describe the maker's own API; where they conflict with a known fact, the fact wins.

For temperature and topP, optimize for creative writing, storytelling, and roleplay — the primary use case is an AI writing assistant. Prefer settings that produce varied, engaging prose without being incoherent.

If you cannot determine a value from the search results, use reasonable defaults based on common knowledge of the model.`
}

/**
 * Build the user prompt with search results
 */
function buildUserPrompt(
  provider: string,
  modelName: string,
  facts: ModelFacts,
  specsSearchResults: string | null,
  settingsSearchResults: string,
  pricing: string | null
): string {
  const specsSection = specsSearchResults === null
    ? ''
    : `\n## Search Results: Model Specifications\n${specsSearchResults}\n`
  const pricingSection = pricing === null
    ? ''
    : `\n## Prices (for judging capability)\n${pricing}\n`
  return `Analyze the following model and determine its optimal configuration:

Provider: ${provider}
Model: ${modelName}

## Known facts (authoritative)
${describeKnownFacts(facts)}
${specsSection}${pricingSection}
## Search Results: Recommended Settings
${settingsSearchResults}

Respond with the JSON object only.`
}

/**
 * Validate and clamp the LLM's estimate to safe ranges
 */
function validateResult(raw: Record<string, unknown>): EstimatedSettings {
  const maxContext = Math.max(1, Math.round(Number(raw.maxContext) || 4096))
  const maxTokens = Math.max(1, Math.round(Number(raw.maxTokens) || 4096))
  const temperature = Math.min(2, Math.max(0, Number(raw.temperature) || 0.7))
  const topP = Math.min(1, Math.max(0, Number(raw.topP) || 1))
  const isDangerousCompatible = Boolean(raw.isDangerousCompatible)
  const capability = parseModelCapability(raw.capability)

  return { maxContext, maxTokens, temperature, topP, isDangerousCompatible, capability }
}

/**
 * Get the decrypted API key for a connection profile.
 * Returns '' for a profile with no key on a provider that does not require
 * one (Ollama, a llama-server without `--api-key`).
 */
async function getApiKey(profile: ConnectionProfile): Promise<string> {
  if (!profile.apiKeyId) {
    if (!requiresApiKey(profile.provider)) return ''
    throw new Error(`Profile "${profile.name}" has no API key configured`)
  }
  const repos = getRepositories()
  const apiKey = await repos.connections.findApiKeyById(profile.apiKeyId)
  if (!apiKey) {
    throw new Error(`Could not retrieve API key for profile "${profile.name}"`)
  }
  return apiKey.key_value
}

/**
 * Pick candidate profiles for auto-configure analysis, ordered by preference.
 *
 * Order:
 * 1. The default profile (respects the user's choice).
 * 2. For each other provider, its strongest profile (`compareProfileStrength`).
 *
 * Profiles without an API key are skipped unless their provider requires none.
 */
function pickAutoConfigureCandidates(
  allProfiles: ConnectionProfile[],
  defaultProfile: ConnectionProfile
): ConnectionProfile[] {
  const eligible = allProfiles.filter(p => !!p.apiKeyId || !requiresApiKey(p.provider))

  // Strongest profile per provider (excluding the default's provider, which the default already represents).
  const bestByProvider = new Map<string, ConnectionProfile>()
  for (const p of eligible) {
    if (p.provider === defaultProfile.provider) continue
    const current = bestByProvider.get(p.provider)
    if (!current || compareProfileStrength(p, current) < 0) {
      bestByProvider.set(p.provider, p)
    }
  }

  const others = Array.from(bestByProvider.values()).sort(compareProfileStrength)

  return [defaultProfile, ...others]
}

/**
 * Attempt to clean up a malformed LLM response using a cheap LLM
 */
async function cleanupWithCheapLLM(
  rawResponse: string,
  currentProfile: ConnectionProfile,
  allProfiles: ConnectionProfile[],
  userId: string
): Promise<EstimatedSettings> {
  logger.info('[Auto-Configure] Primary parse failed, attempting cheap LLM cleanup', {
    responseLength: rawResponse.length,
  })

  const cheapSelection = getCheapLLMProvider(currentProfile, undefined, allProfiles)
  const cheapProvider = await createLLMProvider(cheapSelection.provider, cheapSelection.baseUrl)

  let cheapApiKey = ''
  if (cheapSelection.connectionProfileId) {
    const repos = getRepositories()
    const cheapProfile = await repos.connections.findById(cheapSelection.connectionProfileId)
    if (cheapProfile?.apiKeyId) {
      const key = await repos.connections.findApiKeyById(cheapProfile.apiKeyId)
      if (key) cheapApiKey = key.key_value
    }
  }

  const cleanupMessages: LLMMessage[] = [
    {
      role: 'system',
      content: 'You are a JSON repair assistant. Extract and return ONLY a valid JSON object from the following text. The JSON must have these fields: maxContext (number), maxTokens (number), temperature (number), topP (number), isDangerousCompatible (boolean), capability (one of "light", "workhorse", "flagship", or null). Return the JSON object only, no markdown or explanation.',
    },
    {
      role: 'user',
      content: rawResponse,
    },
  ]

  const cleanupStartedAt = Date.now()
  const cleanupResponse = await cheapProvider.sendMessage(
    { messages: cleanupMessages, model: cheapSelection.modelName, temperature: 0.1, maxTokens: withReasoningHeadroom(500), profileParameters: cheapSelection.profileParameters },
    cheapApiKey
  )
  const cleanupDurationMs = Date.now() - cleanupStartedAt

  logLLMCall({
    userId,
    type: 'AUTO_CONFIGURE',
    provider: cheapSelection.provider,
    modelName: cheapSelection.modelName,
    connectionProfileId: cheapSelection.connectionProfileId ?? null,
    request: {
      messages: cleanupMessages.map(m => ({ role: m.role, content: m.content })),
      temperature: 0.1,
      maxTokens: withReasoningHeadroom(500),
    },
    response: { content: cleanupResponse.content },
    usage: cleanupResponse.usage,
    cacheUsage: cleanupResponse.cacheUsage,
    durationMs: cleanupDurationMs,
  }).catch(err => {
    logger.warn('[Auto-Configure] Failed to log cheap LLM cleanup call', {
      error: getErrorMessage(err),
    })
  })

  const parsed = parseLLMJson<Record<string, unknown>>(cleanupResponse.content)
  return validateResult(parsed)
}

/**
 * Run the analysis LLM call against a single profile and parse the result.
 * Falls back to cheap-LLM JSON cleanup on parse failure. Throws on any failure.
 */
async function analyzeWithProfile(
  profile: ConnectionProfile,
  messages: LLMMessage[],
  userId: string,
  allProfiles: ConnectionProfile[]
): Promise<EstimatedSettings> {
  const apiKey = await getApiKey(profile)
  const llmProvider = await createLLMProvider(profile.provider, profile.baseUrl ?? undefined)

  const startedAt = Date.now()
  const response = await llmProvider.sendMessage(
    { messages, model: profile.modelName, temperature: 0.2, maxTokens: 1000, profileParameters: profileParams(profile) },
    apiKey
  )
  const durationMs = Date.now() - startedAt

  logLLMCall({
    userId,
    type: 'AUTO_CONFIGURE',
    provider: profile.provider,
    modelName: profile.modelName,
    connectionProfileId: profile.id,
    request: {
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      temperature: 0.2,
      maxTokens: 1000,
    },
    response: { content: response.content },
    usage: response.usage,
    cacheUsage: response.cacheUsage,
    durationMs,
  }).catch(err => {
    logger.warn('[Auto-Configure] Failed to log LLM call', {
      error: getErrorMessage(err),
    })
  })

  try {
    const parsed = parseLLMJson<Record<string, unknown>>(response.content)
    return validateResult(parsed)
  } catch (primaryError) {
    return await cleanupWithCheapLLM(response.content, profile, allProfiles, userId).catch(cleanupError => {
      logger.warn('[Auto-Configure] Primary and cleanup parsing both failed for profile', {
        profileId: profile.id,
        provider: profile.provider,
        modelName: profile.modelName,
        primaryError: getErrorMessage(primaryError),
        cleanupError: getErrorMessage(cleanupError),
      })
      throw new Error(
        `Failed to parse response from ${profile.provider}: ${getErrorMessage(primaryError)}`
      )
    })
  }
}

/**
 * The decrypted key a target reaches its provider with, or '' when it has
 * none (keyless providers, a new profile with no key chosen yet, a key that
 * no longer resolves). A missing key only costs the live catalog.
 */
async function resolveTargetApiKey(target: AutoConfigureTarget): Promise<string> {
  if (!target.apiKeyId) return ''
  try {
    // A stored key is loaded through the provider target, as every model list
    // and probe loads one: it goes only to the provider it was saved for. A
    // key that is gone, or was saved for another provider, is not sent, and
    // only the live catalog is lost.
    const resolved = await resolveProviderTarget(
      getRepositories(),
      { provider: target.provider, apiKeyId: target.apiKeyId, baseUrl: target.baseUrl },
      { baseUrlOptional: true, keyOptional: true },
    )
    if (!resolved.ok) {
      logger.warn('[Auto-Configure] The target profile\'s API key cannot be used for this provider; skipping its live catalog', {
        provider: target.provider,
        reason: resolved.message,
      })
      return ''
    }
    logger.debug('[Auto-Configure] Target key resolved for the live catalog', {
      provider: resolved.provider,
      hasApiKey: !!resolved.apiKey,
    })
    return resolved.apiKey
  } catch (error) {
    logger.warn('[Auto-Configure] Could not read the target profile\'s API key; skipping its live catalog', {
      provider: target.provider,
      error: getErrorMessage(error),
    })
    return ''
  }
}

/**
 * The ids of the user's profiles on the target's route (provider, model and
 * base URL), whose logs are the observed tool evidence. Empty when they
 * cannot be read: the observation is only skipped.
 */
async function resolveRouteProfileIds(target: AutoConfigureTarget): Promise<string[]> {
  try {
    const profiles = await getRepositories().connections.findAll()
    const ids = sameRouteProfileIds(profiles, target)
    logger.debug('[Auto-Configure] Route profiles for observed tool reliability', {
      provider: target.provider,
      modelName: target.modelName,
      profiles: ids.length,
    })
    return ids
  } catch (error) {
    logger.warn('[Auto-Configure] Could not list profiles; skipping observed tool reliability', {
      provider: target.provider,
      error: getErrorMessage(error),
    })
    return []
  }
}

/**
 * Ask the analysis LLMs for an estimate, trying the default profile and then
 * one profile per other provider. Returns null (with the reasons logged) when
 * no profile is configured or every candidate fails.
 */
async function estimateWithLLM(
  messages: LLMMessage[],
  userId: string
): Promise<{ estimate: EstimatedSettings | null; failures: string[] }> {
  const repos = getRepositories()
  const defaultProfile = await repos.connections.findDefault()
  if (!defaultProfile) {
    return { estimate: null, failures: ['No default connection profile configured.'] }
  }

  const allProfiles = await repos.connections.findAll()
  const candidates = pickAutoConfigureCandidates(allProfiles, defaultProfile)
  const failures: string[] = []

  for (const candidate of candidates) {
    try {
      logger.info('[Auto-Configure] Attempting analysis', {
        provider: candidate.provider,
        modelName: candidate.modelName,
        isDefault: candidate.id === defaultProfile.id,
      })
      const estimate = await analyzeWithProfile(candidate, messages, userId, allProfiles)
      if (candidate.id !== defaultProfile.id) {
        logger.info('[Auto-Configure] Default profile failed, succeeded with fallback', {
          fallbackProvider: candidate.provider,
          fallbackModel: candidate.modelName,
        })
      }
      return { estimate, failures }
    } catch (err) {
      const message = getErrorMessage(err)
      failures.push(`${candidate.provider} (${candidate.modelName}): ${publicErrorMessage(err)}`)
      logger.warn('[Auto-Configure] Candidate failed, trying next', {
        provider: candidate.provider,
        modelName: candidate.modelName,
        error: message,
      })
    }
  }

  return { estimate: null, failures }
}

/**
 * Auto-configure a connection profile: known facts first, web search and an
 * LLM for the rest.
 *
 * Throws only when neither the facts nor any LLM could supply the context and
 * output limits; sampling settings fall back to defaults when no LLM answers
 * (those defaults are never saved to a stored profile).
 *
 * @param target - The profile's provider, model, base URL and key
 * @param userId - The authenticated user's ID
 * @returns Recommended settings for the connection profile, with sources
 */
export async function autoConfigureProfile(
  target: AutoConfigureTarget,
  userId: string
): Promise<AutoConfigureResult> {
  const { provider, modelName } = target
  const baseUrl = target.baseUrl || undefined
  logger.info('[Auto-Configure] Starting auto-configuration', { provider, modelName, hasBaseUrl: !!baseUrl, userId })

  // 1. Known facts.
  const [apiKey, routeProfileIds] = await Promise.all([
    resolveTargetApiKey(target),
    resolveRouteProfileIds(target),
  ])
  const facts = await lookupModelFacts({ provider, modelName, apiKey, baseUrl, routeProfileIds })
  const limitsKnown = facts.maxContext !== undefined && facts.maxTokens !== undefined

  // 2. Web search for what the facts leave open.
  const searchSources: string[] = []
  let specsFormatted: string | null = null
  let settingsFormatted = 'Web search is not configured; rely on common knowledge of the model.'

  if (await isWebSearchConfigured(userId)) {
    const subject = searchSubject(provider, modelName)
    const searchContext = { userId }
    const [specsSearch, settingsSearch] = await Promise.all([
      limitsKnown
        ? Promise.resolve(null)
        : executeWebSearchTool(
            { query: `${subject} context window maximum output tokens specifications`, maxResults: 5 },
            searchContext
          ),
      executeWebSearchTool(
        { query: `${subject} recommended temperature top_p settings creative writing`, maxResults: 5 },
        searchContext
      ),
    ])

    if (specsSearch?.success && specsSearch.results) {
      searchSources.push(...specsSearch.results.map(r => r.url).filter(Boolean))
    }
    if (settingsSearch.success && settingsSearch.results) {
      searchSources.push(...settingsSearch.results.map(r => r.url).filter(Boolean))
    }

    if (specsSearch) {
      specsFormatted = specsSearch.success && specsSearch.results
        ? formatWebSearchResults(specsSearch.results, specsSearch.providerName)
        : 'No search results found for model specifications.'
    }
    settingsFormatted = settingsSearch.success && settingsSearch.results
      ? formatWebSearchResults(settingsSearch.results, settingsSearch.providerName)
      : 'No search results found for recommended settings.'
  } else {
    logger.info('[Auto-Configure] Web search not configured; using catalog facts and model knowledge only', {
      provider,
      modelName,
    })
  }

  // 3. The LLM's estimate.
  const pricing = await describePricing(provider, modelName)
  const messages: LLMMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildUserPrompt(provider, modelName, facts, specsFormatted, settingsFormatted, pricing) },
  ]
  const { estimate, failures } = await estimateWithLLM(messages, userId)

  if (!estimate && !limitsKnown) {
    throw new Error(
      `Auto-configure could not find this model's limits in any catalog, and no LLM could estimate them. ${failures.join('; ')}`
    )
  }

  // 4. Merge: facts outrank the estimate; the class follows the limits.
  const fieldSources = {} as Record<AutoConfigureField, ModelFactSource>
  const pick = <T>(field: AutoConfigureField, fact: T | undefined, estimated: T | undefined, fallback: T): T => {
    if (fact !== undefined) {
      fieldSources[field] = facts.sources[field as keyof ModelFacts['sources']] ?? ESTIMATED
      return fact
    }
    if (estimated !== undefined) {
      fieldSources[field] = ESTIMATED
      return estimated
    }
    fieldSources[field] = DEFAULTED
    return fallback
  }

  const maxContext = pick('maxContext', facts.maxContext, estimate?.maxContext, 4096)
  // The class follows the model's stated limits; the profile's Max Tokens is
  // lowered when the stated limit is nearly the whole window.
  const statedMaxTokens = Math.min(pick('maxTokens', facts.maxTokens, estimate?.maxTokens, 4096), maxContext)
  const maxTokens = practicalMaxTokens(maxContext, statedMaxTokens)
  if (maxTokens !== statedMaxTokens) {
    const stated = fieldSources.maxTokens
    fieldSources.maxTokens = {
      kind: 'derived',
      label: `half the context window; the stated limit of ${statedMaxTokens.toLocaleString('en-US')} (${stated.label}) leaves no room for a prompt`,
    }
    logger.debug('[Auto-Configure] Lowered an output limit that was nearly the whole context window', {
      provider,
      modelName,
      maxContext,
      statedMaxTokens,
      maxTokens,
    })
  }
  const temperature = pick('temperature', undefined, estimate?.temperature, 0.7)
  const topP = pick('topP', undefined, estimate?.topP, 1)
  const isDangerousCompatible = pick('isDangerousCompatible', undefined, estimate?.isDangerousCompatible, false)

  const modelClass = deriveModelClass(maxContext, statedMaxTokens)
  fieldSources.modelClass = DERIVED

  // No catalog states how capable a model is; only the estimate can.
  const capability = estimate?.capability ?? null
  fieldSources.capability = capability ? CAPABILITY_JUDGED : estimate ? CAPABILITY_UNDECIDED : CAPABILITY_UNASKED

  const supportsTools = facts.supportsTools ?? null
  fieldSources.supportsTools = facts.sources.supportsTools ?? { kind: 'default', label: 'unknown — no catalog states it' }
  const supportsImages = facts.supportsImages ?? null
  fieldSources.supportsImages = facts.sources.supportsImages ?? { kind: 'default', label: 'unknown — no catalog states it' }

  const result: AutoConfigureResult = {
    maxContext,
    maxTokens,
    temperature,
    topP,
    isDangerousCompatible,
    modelClass,
    capability,
    supportsTools,
    supportsImages,
    pseudoToolMode: supportsTools === false ? 'simple-json' : null,
    fieldSources,
    searchSources,
    ...(facts.catalogError ? { catalogError: facts.catalogError } : {}),
  }

  logger.info('[Auto-Configure] Auto-configuration complete', {
    provider,
    modelName,
    usedLLM: !!estimate,
    result: {
      maxContext,
      maxTokens,
      temperature,
      topP,
      modelClass,
      capability,
      isDangerousCompatible,
      supportsTools,
      supportsImages,
    },
    toolReliability: facts.toolReliability,
    sources: Object.fromEntries(Object.entries(fieldSources).map(([k, v]) => [k, v.kind])),
  })

  return result
}

/**
 * The profile changes an Auto-Configure result implies, for a stored
 * profile, and the list of settings left as they were.
 *
 * - `isDangerousCompatible` is never written; it is listed in `kept` when the
 *   profile has the mark or the analysis judged the model uncensored.
 * - `temperature` and `top_p` are each written only when the profile has none
 *   or still has the form's starting value (`STARTING_SAMPLING`), and only
 *   when the analysis value did not come from a `default` fallback. A value
 *   changed from the starting value is kept as stored and listed in `kept`.
 * - Tool mode moves only toward simple-json, and only from 'auto' or
 *   'native'; a profile on 'text-block' is left alone and listed in `kept`.
 * - Image support is written only when a catalog states it, capability only
 *   when the analysis judged one, and the class is recorded as derived.
 */
export function profileUpdateFromAutoConfigure(
  profile: Pick<ConnectionProfile, 'parameters' | 'pseudoToolMode' | 'isDangerousCompatible'>,
  result: AutoConfigureResult
): { update: Record<string, unknown>; kept: AutoConfigureKeptSetting[] } {
  const existingParams: Record<string, unknown> = typeof profile.parameters === 'string'
    ? JSON.parse(profile.parameters)
    : (profile.parameters || {})
  const existingSampling = resolveSamplingParams(existingParams)
  const kept: AutoConfigureKeptSetting[] = []

  const keptTemperature = existingSampling.temperature !== undefined
    && existingSampling.temperature !== STARTING_SAMPLING.temperature
  const keptTopP = existingSampling.topP !== undefined
    && existingSampling.topP !== STARTING_SAMPLING.topP

  const parameters: Record<string, unknown> = { ...existingParams }
  if (keptTemperature) {
    kept.push('temperature')
  } else if (result.fieldSources.temperature?.kind !== 'default') {
    parameters.temperature = result.temperature
  }
  parameters.max_tokens = result.maxTokens
  if (keptTopP) {
    kept.push('topP')
  } else if (result.fieldSources.topP?.kind !== 'default') {
    parameters.top_p = result.topP
  }

  if (profile.isDangerousCompatible || result.isDangerousCompatible) {
    kept.push('isDangerousCompatible')
  }

  const update: Record<string, unknown> = {
    maxContext: result.maxContext,
    maxTokens: result.maxTokens,
    modelClass: result.modelClass,
    modelClassSource: result.modelClass ? 'derived' : null,
    parameters,
  }
  if (result.supportsImages !== null) {
    update.supportsImageUpload = result.supportsImages
  }
  if (result.capability !== null) {
    update.capability = result.capability
  }
  const currentMode = profile.pseudoToolMode ?? 'auto'
  if (result.pseudoToolMode === 'simple-json') {
    if (currentMode === 'auto' || currentMode === 'native') {
      update.pseudoToolMode = 'simple-json'
    } else if (currentMode === 'text-block') {
      kept.push('pseudoToolMode')
    }
  }
  return { update, kept }
}
