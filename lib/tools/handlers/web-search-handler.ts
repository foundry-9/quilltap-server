/**
 * Web Search Tool Handler
 *
 * This handler performs web searches when the LLM explicitly requests
 * real-time information from the internet.
 *
 * Uses pluggable search provider plugins registered via the search provider
 * registry. Which one runs is chosen by `resolveSearchProvider` alone: the
 * chat's choice, then its project's, then the instance-wide one, then every
 * other provider that can run, in registration order — a choice that cannot
 * run, or whose search fails, falls through to the next (#433). Falls back to
 * the SERPER_API_KEY env var when no search provider is registered at all.
 */

import {
  WebSearchToolOutput,
  WebSearchResult,
  validateWebSearchInput,
} from '../web-search-tool'
import { logger } from '@/lib/logger'
import { withTimeout } from '@/lib/promise-timeout'
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { pluginRegistry } from '@/lib/plugins/registry'
import { rewriteLocalhostUrl } from '@/lib/host-rewrite'
import type { SearchProviderPlugin } from '@quilltap/plugin-sdk'

import { getRepositories } from '@/lib/repositories/factory'
import { getWebSearchSettings } from '@/lib/instance-settings'
import { chatSettingCandidates } from '@/lib/settings/chat-ladder'

/** How long one provider search may take before the tool call gives up on it. */
const WEB_SEARCH_TIMEOUT_MS = 30_000

// ============================================================================
// LEGACY SERPER TYPES (for env var fallback — deprecated)
// ============================================================================

interface SerperOrganicResult {
  title: string
  link: string
  snippet: string
  date?: string
  position?: number
}

interface SerperKnowledgeGraph {
  title?: string
  type?: string
  description?: string
  source?: { name: string; link: string }
}

interface SerperResponse {
  organic?: SerperOrganicResult[]
  knowledgeGraph?: SerperKnowledgeGraph
  searchParameters?: {
    q: string
    num?: number
  }
  credits?: number
}

/**
 * Context required for web search execution
 */
export interface WebSearchToolContext {
  /** User ID for authentication and logging */
  userId: string
  /**
   * The chat the search runs in, if any. Its `webSearchProviderName` (and, when
   * `projectId` is absent, its project's) take part in choosing the provider.
   */
  chatId?: string | null
  /**
   * The project the search runs in, if any. Its `webSearchProviderName` is
   * consulted after the chat's. Defaults to the chat's own project.
   */
  projectId?: string | null
}

/**
 * Error thrown during web search execution
 */
export class WebSearchError extends Error {
  constructor(
    message: string,
    public code: 'VALIDATION_ERROR' | 'SEARCH_ERROR' | 'API_ERROR' | 'CONFIG_ERROR'
  ) {
    super(message)
    this.name = 'WebSearchError'
  }
}

/** Legacy Serper API endpoint (for env var fallback) */
const SERPER_API_URL = 'https://google.serper.dev/search'

/**
 * Whether a web search would actually have a backend to run on for this user.
 *
 * It asks the question the way {@link executeWebSearchTool} answers it, through
 * {@link resolveSearchProvider}: a registered search provider that needs no API
 * key or has an active one; failing any provider, the legacy `SERPER_API_KEY`
 * env var. A provider that is registered but has no key is NOT configured —
 * offering `search_web` then only buys a failure on every call. A selected
 * provider that cannot run falls through to one that can, so the answer does
 * not depend on the chat or project: the tool is offered exactly when at least
 * one provider can run. Never throws: a key lookup that fails reads as no key.
 */
export async function isWebSearchConfigured(userId: string): Promise<boolean> {
  const resolved = await resolveSearchProvider({ userId })
  if (!resolved) {
    return !!process.env.SERPER_API_KEY
  }
  if (resolved.candidates.length === 0) {
    logger.debug('Web search providers are registered but none has an API key; web search is not configured', {
      userId,
      providers: resolved.registered,
    })
    return false
  }
  return true
}

/** One installed search provider, as the settings pickers and the Almanack show it. */
export interface WebSearchProviderChoice {
  /** The provider's `metadata.providerName` — the value a selection stores. */
  providerName: string
  displayName: string
  requiresApiKey: boolean
  /** It needs no API key, or has an active one: a search could run on it. */
  ready: boolean
}

/**
 * Every registered search provider and whether it can run, in registration
 * order. What the "Web search provider" pickers offer (only the ready ones are
 * selectable). Display names and readiness only — never a key. Never throws.
 */
export async function listWebSearchProviders(): Promise<WebSearchProviderChoice[]> {
  const keys = createKeyLookup()
  const providers = await Promise.all(
    searchProviderRegistry.getAllProviders().map(async (provider) => ({
      providerName: provider.metadata.providerName,
      displayName: provider.metadata.displayName,
      requiresApiKey: provider.config.requiresApiKey,
      ready: !provider.config.requiresApiKey || !!(await keys(provider.metadata.providerName)),
    })),
  )
  logger.debug('Listed web search providers', {
    registered: providers.length,
    ready: providers.filter((p) => p.ready).length,
  })
  return providers
}

/**
 * A read-only account of the installed search backends, for diagnostics (the
 * Almanack). `active` is {@link resolveSearchProvider}'s own first choice
 * outside any chat or project (the instance-wide selection, else automatic),
 * so the report names the provider a search would really try first.
 */
export async function describeWebSearchBackends(userId: string): Promise<{
  providers: Array<{ displayName: string; requiresApiKey: boolean; ready: boolean }>
  active: string | null
  legacySerperEnv: boolean
}> {
  const providers = await listWebSearchProviders()
  const resolved = await resolveSearchProvider({ userId })
  const first = resolved?.candidates[0]
  logger.debug('Described web search backends', {
    userId,
    registered: providers.length,
    usable: !!first,
    selected: resolved?.selected.global ?? null,
  })
  return {
    providers: providers.map(({ displayName, requiresApiKey, ready }) => ({ displayName, requiresApiKey, ready })),
    active: first ? first.provider.metadata.displayName : null,
    legacySerperEnv: !!process.env.SERPER_API_KEY,
  }
}

/** Where a candidate came from: a level's selection, or the automatic rule. */
type SearchCandidateSource = 'chat' | 'project' | 'global' | 'automatic'

/** A provider a search may run on, in the order it is tried. */
interface SearchCandidate {
  provider: SearchProviderPlugin
  apiKey: string
  source: SearchCandidateSource
}

/** The providers a web search runs on, as {@link resolveSearchProvider} ordered them. */
interface SearchResolution {
  /** Display names of every registered provider. */
  registered: string[]
  /** The providers that can run, in the order they are tried; empty when none has a key. */
  candidates: SearchCandidate[]
  /** What each level named (a `providerName`), whether or not it can run. */
  selected: { chat: string | null; project: string | null; global: string | null }
}

/** The search scope: who is searching, and in which chat and project. */
export type WebSearchScope = WebSearchToolContext

/**
 * Choose the search providers a web search runs on, in order. This is the only
 * place that decides it (#433):
 *
 *  1. the chat's `webSearchProviderName`,
 *  2. its project's `webSearchProviderName`,
 *  3. the instance-wide `webSearch.providerName`,
 *  4. every other registered provider that can run, in registration order.
 *
 * A provider "can run" when it needs no API key or has an active one stored.
 * A selection naming a provider that is not registered, or that has no key,
 * is passed over. Surfaces with no chat or project (the Brahma Console, the
 * Scenario Builder, one-shot loops, research consults) get the global choice.
 * A selection that cannot be read reads as none. Never throws.
 *
 * @returns null when no provider is registered.
 */
async function resolveSearchProvider(scope: WebSearchScope): Promise<SearchResolution | null> {
  const providers = searchProviderRegistry.getAllProviders()
  if (providers.length === 0) {
    return null
  }

  const selected = await readSelections(scope)
  const keys = createKeyLookup()
  const order: Array<{ provider: SearchProviderPlugin; source: SearchCandidateSource }> = []
  const seen = new Set<string>()
  // The levels' order is the chat-setting ladder's (`webSearchProvider`).
  const levels = chatSettingCandidates('webSearchProvider', {
    chat: { webSearchProviderName: selected.chat },
    project: { webSearchProviderName: selected.project },
    instance: { webSearch: { providerName: selected.global } },
  }).map(({ value, source }): [SearchCandidateSource, string | null] => [
    source === 'instance' ? 'global' : source === 'project' ? 'project' : 'chat',
    value,
  ])
  for (const [source, name] of levels) {
    if (!name || seen.has(name)) continue
    const provider = searchProviderRegistry.getProvider(name)
    if (!provider) {
      logger.debug('Selected web search provider is not installed; passing over it', {
        userId: scope.userId,
        level: source,
        provider: name,
      })
      continue
    }
    seen.add(name)
    order.push({ provider, source })
  }
  for (const provider of providers) {
    if (seen.has(provider.metadata.providerName)) continue
    seen.add(provider.metadata.providerName)
    order.push({ provider, source: 'automatic' })
  }

  const candidates: SearchCandidate[] = []
  for (const { provider, source } of order) {
    if (!provider.config.requiresApiKey) {
      candidates.push({ provider, apiKey: '', source })
      continue
    }
    const apiKey = await keys(provider.metadata.providerName)
    if (apiKey) {
      candidates.push({ provider, apiKey, source })
    } else if (source !== 'automatic') {
      logger.debug('Selected web search provider has no API key; passing over it', {
        userId: scope.userId,
        level: source,
        provider: provider.metadata.providerName,
      })
    }
  }

  logger.debug('Resolved web search providers', {
    userId: scope.userId,
    chatId: scope.chatId ?? null,
    selected,
    order: candidates.map((c) => `${c.provider.metadata.providerName}:${c.source}`),
    registeredCount: providers.length,
  })
  return {
    registered: providers.map((p) => p.metadata.displayName),
    candidates,
    selected,
  }
}

/**
 * What the chat, its project and the instance name as their search provider.
 * Each read that fails reads as no selection: a broken read must never stop a
 * search that could run on the automatic rule.
 */
async function readSelections(scope: WebSearchScope): Promise<SearchResolution['selected']> {
  let chat: string | null = null
  let projectId = scope.projectId ?? null
  if (scope.chatId) {
    try {
      const row = await getRepositories().chats.findById(scope.chatId)
      chat = row?.webSearchProviderName ?? null
      projectId = projectId ?? row?.projectId ?? null
    } catch (error) {
      logger.warn('Could not read the chat\'s web search provider; ignoring it', {
        userId: scope.userId,
        chatId: scope.chatId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  let project: string | null = null
  if (projectId) {
    try {
      const row = await getRepositories().projects.findById(projectId)
      project = chatSettingCandidates('webSearchProvider', { project: row })[0]?.value ?? null
    } catch (error) {
      logger.warn('Could not read the project\'s web search provider; ignoring it', {
        userId: scope.userId,
        projectId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  let global: string | null = null
  try {
    const webSearch = await getWebSearchSettings()
    global = chatSettingCandidates('webSearchProvider', { instance: { webSearch } })[0]?.value ?? null
  } catch (error) {
    logger.warn('Could not read the instance web search provider; ignoring it', {
      userId: scope.userId,
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return { chat, project, global }
}

/** Where a search provider's base URL came from. */
type SearchBaseUrlSource = 'manifest' | 'plugin-config' | 'none'

/**
 * The base URL a search provider is called with (#579). No setting holds a
 * search base URL, so it is the plugin's declared default: the manifest's
 * `searchProviderConfig.baseUrlDefault` (found through the plugin that owns
 * the provider, as the loader recorded it), else the `baseUrlDefault` in the
 * plugin's own `config`. A default the plugin declares is its own endpoint,
 * like a chat provider's, so it is not a `safeFetch` URL; it must still be an
 * http(s) URL with no credentials in it, or nothing is passed. It goes
 * through the same localhost rewrite as a search key check.
 */
function resolveSearchBaseUrl(provider: SearchProviderPlugin): { baseUrl: string | undefined; source: SearchBaseUrlSource } {
  const providerName = provider.metadata.providerName
  const owner = searchProviderRegistry.getOwningPluginName(providerName)
  const manifestDefault = owner ? pluginRegistry.get(owner)?.manifest.searchProviderConfig?.baseUrlDefault : undefined
  const declared: Array<[SearchBaseUrlSource, string | undefined]> = [
    ['manifest', manifestDefault],
    ['plugin-config', provider.config.baseUrlDefault],
  ]
  for (const [source, candidate] of declared) {
    const raw = candidate?.trim()
    if (!raw) continue
    const refusal = searchBaseUrlProblem(raw)
    if (refusal) {
      logger.warn('A search provider\'s declared base URL is not usable; it is not passed on', {
        provider: providerName,
        owner,
        source,
        reason: refusal,
      })
      return { baseUrl: undefined, source: 'none' }
    }
    const baseUrl = rewriteLocalhostUrl(raw)
    logger.debug('Search provider base URL resolved', { provider: providerName, owner, source, rewritten: baseUrl !== raw })
    return { baseUrl, source }
  }
  logger.debug('Search provider declares no base URL', { provider: providerName, owner })
  return { baseUrl: undefined, source: 'none' }
}

/** Why a declared search base URL cannot be used, or null when it can. */
function searchBaseUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'not a URL'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `scheme ${url.protocol} is not http or https`
  if (url.username || url.password) return 'it carries credentials'
  return null
}

/**
 * A lookup of the user's active API key for a search provider, reading the
 * stored keys at most once. A lookup that fails reads as no key.
 */
function createKeyLookup(): (providerName: string) => Promise<string | null> {
  let keysPromise: Promise<Array<{ provider: string; isActive: boolean; key_value: string }> | null> | null = null
  const load = async () => {
    try {
      return await getRepositories().connections.getApiKeys()
    } catch (error) {
      logger.error('Failed to retrieve API keys for search providers', error instanceof Error ? error : undefined)
      return null
    }
  }
  return async (providerName) => {
    keysPromise ??= load()
    const keys = await keysPromise
    const record = keys?.find((key) => key.provider === providerName && key.isActive)
    return record?.key_value || null
  }
}

/**
 * Execute a web search on the providers {@link resolveSearchProvider} chose,
 * trying each in turn until one answers. A provider whose search throws, times
 * out or reports failure is passed over for the next; when every one fails,
 * the error names each provider tried and what it said.
 *
 * Falls back to the SERPER_API_KEY env var when no provider is registered.
 *
 * @param input - The tool input parameters
 * @param context - Execution context: the user, and the chat and project if any
 * @returns Tool output with search results and the provider that ran them
 */
export async function executeWebSearchTool(
  input: unknown,
  context: WebSearchToolContext
): Promise<WebSearchToolOutput> {
  try {
    // Validate input
    const parsed = validateWebSearchInput(input)
    if (!parsed) {
      logger.warn('Web search validation failed', { userId: context.userId, input })
      return {
        success: false,
        error: 'Invalid input: query is required and must be a non-empty string',
        totalFound: 0,
        query: '',
      }
    }

    const { query, maxResults = 5 } = parsed

    const resolved = await resolveSearchProvider(context)
    if (!resolved) {
      // Fallback: Use legacy SERPER_API_KEY env var (deprecated)
      return await executeSerperFallback(query, maxResults, context)
    }

    if (resolved.candidates.length === 0) {
      logger.warn('Web search providers require an API key but none found', {
        userId: context.userId,
        providers: resolved.registered,
      })
      return {
        success: false,
        error: resolved.registered.length === 1
          ? `No API key configured for ${resolved.registered[0]}. Please add your API key in Settings > API Keys.`
          : `No API key configured for a web search provider (${resolved.registered.join(', ')}). Please add an API key for one of them in Settings > API Keys.`,
        totalFound: 0,
        query,
      }
    }

    const failures: Array<{ displayName: string; error: string }> = []
    for (const { provider, apiKey, source } of resolved.candidates) {
      const providerName = provider.metadata.providerName
      const { baseUrl } = resolveSearchBaseUrl(provider)
      let failure: string
      try {
        // A search plugin's request carries no deadline of its own, and a
        // provider that accepts the connection and then says nothing would hold
        // the tool call, and the turn waiting on it, for minutes.
        const providerResult = await withTimeout(
          provider.executeSearch(query, maxResults, apiKey, baseUrl),
          WEB_SEARCH_TIMEOUT_MS,
          `${providerName} did not answer the search within ${WEB_SEARCH_TIMEOUT_MS / 1000} seconds`,
        )

        if (providerResult.success) {
          const results: WebSearchResult[] = (providerResult.results ?? []).map((r) => ({
            title: r.title,
            url: r.url,
            snippet: r.snippet,
            publishedDate: r.publishedDate,
          }))
          logger.info('Web search completed via provider plugin', {
            userId: context.userId,
            chatId: context.chatId ?? null,
            provider: providerName,
            source,
            fellThrough: failures.length,
            query,
            resultsCount: results.length,
          })
          return {
            success: true,
            results,
            totalFound: results.length,
            query,
            providerName,
          }
        }
        failure = providerResult.error ?? 'Search provider returned an error'
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      }

      logger.warn('Web search provider failed; trying the next one', {
        userId: context.userId,
        provider: providerName,
        source,
        error: failure,
        remaining: resolved.candidates.length - failures.length - 1,
      })
      failures.push({ displayName: provider.metadata.displayName, error: failure })
    }

    logger.error('Web search failed on every provider tried', {
      userId: context.userId,
      chatId: context.chatId ?? null,
      tried: failures.map((f) => f.displayName),
    })
    return {
      success: false,
      error: failures.length === 1
        ? failures[0].error
        : `Web search failed on every provider tried: ${failures.map((f) => `${f.displayName} (${f.error})`).join('; ')}`,
      totalFound: 0,
      query,
    }
  } catch (error) {
    logger.error('Web search tool execution failed', { userId: context.userId }, error instanceof Error ? error : undefined)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error during web search',
      totalFound: 0,
      query: typeof input === 'object' && input !== null && 'query' in input
        ? String((input as Record<string, unknown>).query)
        : '',
    }
  }
}

/**
 * Legacy Serper.dev fallback for when no search provider plugin is registered
 * but SERPER_API_KEY env var is set.
 *
 * @deprecated Use a search provider plugin instead. Store API keys in Settings > API Keys.
 */
async function executeSerperFallback(
  query: string,
  maxResults: number,
  context: WebSearchToolContext
): Promise<WebSearchToolOutput> {
  const apiKey = process.env.SERPER_API_KEY
  if (!apiKey) {
    logger.warn('Web search attempted without any search provider or API key', {
      userId: context.userId,
      query,
    })
    return {
      success: false,
      error: 'Web search is not configured. Please add a search provider API key in Settings > API Keys.',
      totalFound: 0,
      query,
    }
  }

  logger.warn('Using deprecated SERPER_API_KEY env var for web search. Please configure the Serper search provider plugin and store the API key in Settings > API Keys instead.', {
    userId: context.userId,
    query,
  })

  // Call Serper API directly (legacy path)
  const response = await fetch(SERPER_API_URL, {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q: query,
      num: maxResults,
    }),
  })

  if (!response.ok) {
    const errorText = await response.text()
    logger.error('Serper API request failed (legacy fallback)', {
      userId: context.userId,
      status: response.status,
      statusText: response.statusText,
      error: errorText,
    })

    if (response.status === 401 || response.status === 403) {
      return {
        success: false,
        error: 'Invalid Serper API key. Please check your SERPER_API_KEY environment variable or configure the API key in Settings > API Keys.',
        totalFound: 0,
        query,
      }
    }

    if (response.status === 429) {
      return {
        success: false,
        error: 'Serper API rate limit exceeded. Please try again later or upgrade your plan at serper.dev.',
        totalFound: 0,
        query,
      }
    }

    return {
      success: false,
      error: `Search API error: ${response.status} ${response.statusText}`,
      totalFound: 0,
      query,
    }
  }

  const data: SerperResponse = await response.json()

  // Map Serper results to our format
  const results: WebSearchResult[] = (data.organic ?? []).map((result) => ({
    title: result.title,
    url: result.link,
    snippet: result.snippet,
    publishedDate: result.date,
  }))

  // If we have a knowledge graph result and few organic results, include it
  const kg = data.knowledgeGraph
  if (kg?.description && results.length < maxResults) {
    results.unshift({
      title: kg.title ?? 'Knowledge Graph',
      url: kg.source?.link ?? '',
      snippet: kg.description,
    })
  }

  logger.info('Web search completed (legacy Serper fallback)', {
    userId: context.userId,
    query,
    resultsCount: results.length,
  })

  return {
    success: true,
    results,
    totalFound: results.length,
    query,
  }
}

/**
 * Format web search results for inclusion in conversation context
 *
 * Delegates to the formatResults() of the provider that ran the search (the
 * `providerName` {@link executeWebSearchTool} returned) if it has one,
 * otherwise uses the built-in formatter. Never picks a provider of its own.
 *
 * @param results - Search results to format
 * @param providerName - The provider that ran the search, if any
 * @returns Formatted string suitable for LLM context
 */
export function formatWebSearchResults(results: WebSearchResult[], providerName?: string | null): string {
  const provider = providerName ? searchProviderRegistry.getProvider(providerName) : null
  if (provider?.formatResults) {
    try {
      return provider.formatResults(results.map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        publishedDate: r.publishedDate,
      })))
    } catch (error) {
      logger.warn('Search provider formatResults failed, using built-in formatter', {
        provider: provider.metadata.providerName,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // Built-in formatter (fallback)
  if (results.length === 0) {
    return 'No search results found.'
  }

  const formatted = results.map((result, index) => {
    const dateStr = result.publishedDate
      ? ` (Published: ${new Date(result.publishedDate).toLocaleDateString()})`
      : ''

    return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`
  })

  return `Found ${results.length} search results:\n\n${formatted.join('\n\n')}`
}
