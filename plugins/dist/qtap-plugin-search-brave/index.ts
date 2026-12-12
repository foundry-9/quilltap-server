/**
 * Brave Web Search Provider Plugin
 *
 * Provides web search via the Brave Search API (Brave's own index).
 * Get an API key at https://brave.com/search/api/ — the Search plan carries a
 * monthly credit that covers roughly 1,000 searches; a card is required to
 * subscribe.
 *
 * The search, the key check, the time limits and the result text come from
 * the SDK's search skeleton (`defineSearchProvider`); this file says how to
 * ask Brave and how to read its answers.
 */

import type { SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { defineSearchProvider } from '@quilltap/plugin-sdk/runtime';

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

const INVALID_KEY = 'Invalid Brave Search API key. Please check your API key in Settings > API Keys.';
const NO_PLAN =
  'No Brave Search API plan was found for this API key. Please subscribe to a Search plan at brave.com/search/api.';
const QUOTA_EXCEEDED =
  'Brave Search API quota exceeded for this billing period. Please check your plan and usage limits at brave.com/search/api.';
const RATE_LIMITED = 'Brave Search API rate limit exceeded. Please try again later.';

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

export const plugin: SearchProviderPlugin = defineSearchProvider({
  pluginName: 'qtap-plugin-search-brave',
  apiName: 'Brave Search API',

  metadata: {
    providerName: 'BRAVE',
    displayName: 'Brave Web Search',
    description: 'Web search results via the Brave Search API',
    abbreviation: 'BRV',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: 'Brave Search API Key',
    requiresBaseUrl: false,
  },

  request: (query, maxResults, apiKey) => ({
    url: buildSearchUrl(query, maxResults),
    method: 'GET',
    headers: {
      'X-Subscription-Token': apiKey,
      Accept: 'application/json',
    },
  }),

  parse: (json, maxResults): SearchResult[] =>
    ((json as BraveSearchResponse).web?.results ?? []).slice(0, maxResults).map((result) => ({
      title: result.title,
      url: result.url,
      snippet: result.description ?? '',
      publishedDate: result.page_age,
    })),

  // Brave answers a bad key with 422 SUBSCRIPTION_TOKEN_INVALID, and tells a
  // missing plan, a spent quota and a rate limit apart only by the body's code.
  errorMessage: (status, bodyText) => {
    const errorCode = parseErrorCode(bodyText);
    if (status === 401 || status === 403 || errorCode === 'SUBSCRIPTION_TOKEN_INVALID') return INVALID_KEY;
    if (errorCode === 'SUBSCRIPTION_NOT_FOUND') return NO_PLAN;
    if (status === 429) return errorCode === 'QUOTA_LIMITED' ? QUOTA_EXCEEDED : RATE_LIMITED;
    return undefined;
  },

  statusMessages: {
    401: INVALID_KEY,
    403: INVALID_KEY,
    429: RATE_LIMITED,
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
});
