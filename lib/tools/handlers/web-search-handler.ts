/**
 * Web Search Tool Handler
 *
 * This handler performs web searches when the LLM explicitly requests
 * real-time information from the internet.
 *
 * Uses pluggable search provider plugins registered via the search provider
 * registry. Falls back to SERPER_API_KEY env var for backwards compatibility.
 */

import {
  WebSearchToolOutput,
  WebSearchResult,
  validateWebSearchInput,
} from '../web-search-tool'
import { logger } from '@/lib/logger'
import { withTimeout } from '@/lib/promise-timeout'
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import type { SearchProviderPlugin } from '@quilltap/plugin-types'

import { getUserRepositories } from '@/lib/repositories/user-scoped'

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
 * offering `search_web` then only buys a failure on every call. Never throws:
 * a key lookup that fails reads as no key.
 */
export async function isWebSearchConfigured(userId: string): Promise<boolean> {
  const resolved = await resolveSearchProvider(userId)
  if (!resolved) {
    return !!process.env.SERPER_API_KEY
  }
  if (!resolved.usable) {
    logger.debug('Web search providers are registered but none has an API key; web search is not configured', {
      userId,
      providers: resolved.registered,
    })
  }
  return resolved.usable
}

/**
 * A read-only account of the installed search backends, for diagnostics (the
 * Almanack). `active` is {@link resolveSearchProvider}'s own choice, so the
 * report names the provider a search would really run on. Display names and
 * readiness only — never a key.
 */
export async function describeWebSearchBackends(userId: string): Promise<{
  providers: Array<{ displayName: string; requiresApiKey: boolean; ready: boolean }>
  active: string | null
  legacySerperEnv: boolean
}> {
  const providers = await Promise.all(
    searchProviderRegistry.getAllProviders().map(async (provider) => ({
      displayName: provider.metadata.displayName,
      requiresApiKey: provider.config.requiresApiKey,
      ready:
        !provider.config.requiresApiKey ||
        !!(await getSearchProviderApiKey(provider.metadata.providerName, userId)),
    })),
  )
  const resolved = await resolveSearchProvider(userId)
  logger.debug('Described web search backends', {
    userId,
    registered: providers.length,
    usable: !!resolved?.usable,
  })
  return {
    providers,
    active: resolved?.usable ? resolved.provider.metadata.displayName : null,
    legacySerperEnv: !!process.env.SERPER_API_KEY,
  }
}

/** The provider a web search runs on, as {@link resolveSearchProvider} chose it. */
type ResolvedSearchProvider =
  | { usable: true; provider: SearchProviderPlugin; apiKey: string }
  | { usable: false; registered: string[] }

/**
 * Choose the search provider a web search runs on. This is the only place that
 * decides it: the first registered provider that can actually run — one that
 * needs no API key, or one with an active key stored. Several search plugins
 * can be installed at once (Serper and Brave are both bundled), so the first
 * registered one is not necessarily the one the user gave a key to.
 *
 * @returns null when no provider is registered; `usable: false` with the
 *   display names of the registered providers when none of them has a key.
 */
async function resolveSearchProvider(userId: string): Promise<ResolvedSearchProvider | null> {
  const providers = searchProviderRegistry.getAllProviders()
  if (providers.length === 0) {
    return null
  }

  for (const provider of providers) {
    if (!provider.config.requiresApiKey) {
      return { usable: true, provider, apiKey: '' }
    }
    const apiKey = await getSearchProviderApiKey(provider.metadata.providerName, userId)
    if (apiKey) {
      logger.debug('Resolved web search provider', {
        userId,
        provider: provider.metadata.providerName,
        registeredCount: providers.length,
      })
      return { usable: true, provider, apiKey }
    }
  }

  return { usable: false, registered: providers.map((p) => p.metadata.displayName) }
}

/**
 * Look up and decrypt the API key for a search provider from the user's stored keys
 */
async function getSearchProviderApiKey(
  providerName: string,
  userId: string
): Promise<string | null> {
  try {
    const repos = getUserRepositories(userId)
    const allKeys = await repos.connections.getAllApiKeys()

    // Find an active API key for this provider
    const apiKeyRecord = allKeys.find(
      (key) => key.provider === providerName && key.isActive
    )

    if (!apiKeyRecord) {
      return null
    }

    return apiKeyRecord.key_value
  } catch (error) {
    logger.error('Failed to retrieve API key for search provider', {
      provider: providerName,
      userId,
    }, error instanceof Error ? error : undefined)
    return null
  }
}

/**
 * Execute a web search using the registered search provider plugin
 *
 * Uses the search provider registry to find the appropriate backend.
 * Falls back to SERPER_API_KEY env var for backwards compatibility.
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user ID
 * @returns Tool output with search results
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

    // Try to use a registered search provider plugin
    const resolved = await resolveSearchProvider(context.userId)

    if (resolved && !resolved.usable) {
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

    if (resolved) {
      const { provider, apiKey } = resolved

      // Execute search via the provider plugin
      // A search plugin's request carries no deadline of its own, and a
      // provider that accepts the connection and then says nothing would hold
      // the tool call, and the turn waiting on it, for minutes.
      const providerResult = await withTimeout(
        provider.executeSearch(query, maxResults, apiKey, undefined),
        WEB_SEARCH_TIMEOUT_MS,
        `${provider.metadata.providerName} did not answer the search within ${WEB_SEARCH_TIMEOUT_MS / 1000} seconds`,
      )

      // Map provider results to our internal format
      const results: WebSearchResult[] = (providerResult.results ?? []).map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        publishedDate: r.publishedDate,
      }))

      logger.info('Web search completed via provider plugin', {
        userId: context.userId,
        provider: provider.metadata.providerName,
        query,
        resultsCount: results.length,
        success: providerResult.success,
      })

      if (!providerResult.success) {
        return {
          success: false,
          error: providerResult.error ?? 'Search provider returned an error',
          totalFound: 0,
          query,
        }
      }

      return {
        success: true,
        results,
        totalFound: results.length,
        query,
      }
    }

    // Fallback: Use legacy SERPER_API_KEY env var (deprecated)
    return await executeSerperFallback(query, maxResults, context)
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
 * Delegates to the search provider plugin's formatResults() if available,
 * otherwise uses the built-in formatter.
 *
 * @param results - Search results to format
 * @returns Formatted string suitable for LLM context
 */
export function formatWebSearchResults(results: WebSearchResult[]): string {
  // Try to use the active search provider's formatter
  const provider = searchProviderRegistry.getDefaultProvider()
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
