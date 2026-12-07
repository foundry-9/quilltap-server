/**
 * Brave Web Search Provider Plugin
 *
 * Provides web search via the Brave Search API (Brave's own index).
 * Get an API key at https://brave.com/search/api/ — the Search plan carries a
 * monthly credit that covers roughly 1,000 searches; a card is required to
 * subscribe.
 */

import type {
  SearchProviderPlugin,
  SearchResult,
  SearchOutput,
} from '@quilltap/plugin-types';
import { buildRequestAbortSignal, getQuilltapUserAgent } from '@quilltap/plugin-utils';

// ============================================================================
// BRAVE API TYPES
// ============================================================================

interface BraveWebResult {
  title: string;
  url: string;
  description?: string;
  /** The page's published or last-modified date */
  page_age?: string;
  /** Human-readable age, e.g. "2 days ago" */
  age?: string;
}

interface BraveSearchResponse {
  web?: {
    results?: BraveWebResult[];
  };
}

interface BraveErrorResponse {
  error?: {
    code?: string;
    detail?: string;
    status?: number;
  };
}

// ============================================================================
// CONSTANTS
// ============================================================================

const BRAVE_API_URL = 'https://api.search.brave.com/res/v1/web/search';

/** Brave's `count` parameter accepts 1–20 */
const BRAVE_MAX_COUNT = 20;

// ============================================================================
// HELPERS
// ============================================================================

/**
 * Build the request URL. `text_decorations=false` keeps `<strong>` highlight
 * markers out of the snippets; `result_filter=web` skips the news, video and
 * infobox blocks this plugin does not read.
 */
function buildSearchUrl(query: string, count: number): string {
  const params = new URLSearchParams({
    q: query,
    count: String(Math.min(Math.max(Math.trunc(count) || 1, 1), BRAVE_MAX_COUNT)),
    text_decorations: 'false',
    result_filter: 'web',
  });
  return `${BRAVE_API_URL}?${params.toString()}`;
}

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    'X-Subscription-Token': apiKey,
    Accept: 'application/json',
    'User-Agent': getQuilltapUserAgent(),
  };
}

/** Read Brave's error code out of an error body, if it is one. */
function parseErrorCode(errorText: string): string | undefined {
  try {
    const body = JSON.parse(errorText) as BraveErrorResponse;
    return typeof body.error?.code === 'string' ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

// ============================================================================
// PLUGIN IMPLEMENTATION
// ============================================================================

export const plugin: SearchProviderPlugin = {
  metadata: {
    providerName: 'BRAVE',
    displayName: 'Brave Web Search',
    description: 'Web search results via the Brave Search API',
    abbreviation: 'BRV',
    colors: {
      bg: 'bg-sky-100',
      text: 'text-sky-800',
      icon: 'text-sky-600',
    },
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: 'Brave Search API Key',
    requiresBaseUrl: false,
  },

  /**
   * Execute a web search using the Brave Search API
   */
  async executeSearch(
    query: string,
    maxResults: number,
    apiKey: string,
    _baseUrl?: string
  ): Promise<SearchOutput> {
    try {
      const response = await fetch(buildSearchUrl(query, maxResults), {
        method: 'GET',
        headers: buildHeaders(apiKey),
        signal: buildRequestAbortSignal({}),
      });

      if (!response.ok) {
        const errorText = await response.text();
        const errorCode = parseErrorCode(errorText);

        // Brave answers a bad key with 422 SUBSCRIPTION_TOKEN_INVALID
        if (
          response.status === 401 ||
          response.status === 403 ||
          errorCode === 'SUBSCRIPTION_TOKEN_INVALID'
        ) {
          return {
            success: false,
            error: 'Invalid Brave Search API key. Please check your API key in Settings > API Keys.',
            totalFound: 0,
            query,
          };
        }

        if (errorCode === 'SUBSCRIPTION_NOT_FOUND') {
          return {
            success: false,
            error: 'No Brave Search API plan was found for this API key. Please subscribe to a Search plan at brave.com/search/api.',
            totalFound: 0,
            query,
          };
        }

        if (response.status === 429) {
          return {
            success: false,
            error: errorCode === 'QUOTA_LIMITED'
              ? 'Brave Search API quota exceeded for this billing period. Please check your plan and usage limits at brave.com/search/api.'
              : 'Brave Search API rate limit exceeded. Please try again later.',
            totalFound: 0,
            query,
          };
        }

        return {
          success: false,
          error: `Brave Search API error: ${response.status} ${response.statusText} - ${errorText}`,
          totalFound: 0,
          query,
        };
      }

      const data: BraveSearchResponse = await response.json();

      // Map Brave results to standard format
      const results: SearchResult[] = (data.web?.results ?? [])
        .slice(0, maxResults)
        .map((result) => ({
          title: result.title,
          url: result.url,
          snippet: result.description ?? '',
          publishedDate: result.page_age,
        }));

      return {
        success: true,
        results,
        totalFound: results.length,
        query,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error during Brave web search',
        totalFound: 0,
        query,
      };
    }
  },

  /**
   * Format search results for LLM context
   */
  formatResults(results: SearchResult[]): string {
    if (results.length === 0) {
      return 'No search results found.';
    }

    const formatted = results.map((result, index) => {
      const published = result.publishedDate ? new Date(result.publishedDate) : null;
      const dateStr = published && !Number.isNaN(published.getTime())
        ? ` (Published: ${published.toLocaleDateString()})`
        : '';

      return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`;
    });

    return `Found ${results.length} search results:\n\n${formatted.join('\n\n')}`;
  },

  /**
   * Validate a Brave Search API key by making a minimal search request
   */
  async validateApiKey(apiKey: string, _baseUrl?: string): Promise<boolean> {
    try {
      const response = await fetch(buildSearchUrl('test', 1), {
        method: 'GET',
        headers: buildHeaders(apiKey),
        signal: buildRequestAbortSignal({}),
      });

      return response.ok;
    } catch {
      return false;
    }
  },

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      {
        d: 'M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
        fill: 'currentColor',
      },
    ],
  },
};
