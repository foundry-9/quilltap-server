/**
 * Serper Web Search Provider Plugin
 *
 * Provides web search via the Serper.dev API (Google search results).
 * Get a free API key at https://serper.dev/ (2,500 free searches/month)
 *
 * The search, the key check, the time limits and the result text come from
 * the SDK's search skeleton (`defineSearchProvider`); this file says how to
 * ask Serper and how to read its answers. Serper's `date` is free text, so a
 * relative date ("2 days ago") is shown as written (#486).
 */

import type { SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { defineSearchProvider } from '@quilltap/plugin-sdk/runtime';

// ============================================================================
// SERPER API TYPES
// ============================================================================

interface SerperOrganicResult {
  title: string;
  link: string;
  snippet: string;
  date?: string;
  position?: number;
}

interface SerperKnowledgeGraph {
  title?: string;
  type?: string;
  description?: string;
  source?: { name: string; link: string };
}

interface SerperResponse {
  organic?: SerperOrganicResult[];
  knowledgeGraph?: SerperKnowledgeGraph;
  searchParameters?: {
    q: string;
    num?: number;
  };
  credits?: number;
}

// ============================================================================
// CONSTANTS
// ============================================================================

const SERPER_API_URL = 'https://google.serper.dev/search';

const INVALID_KEY = 'Invalid Serper API key. Please check your API key in Settings > API Keys.';

// ============================================================================
// PLUGIN IMPLEMENTATION
// ============================================================================

export const plugin: SearchProviderPlugin = defineSearchProvider({
  pluginName: 'qtap-plugin-search-serper',
  apiName: 'Serper API',

  metadata: {
    providerName: 'SERPER',
    displayName: 'Serper Web Search',
    description: 'Google search results via the Serper.dev API',
    abbreviation: 'SRP',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: 'Serper API Key',
    requiresBaseUrl: false,
  },

  request: (query, maxResults, apiKey) => ({
    url: SERPER_API_URL,
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ q: query, num: maxResults }),
  }),

  parse: (json, maxResults): SearchResult[] => {
    const data = json as SerperResponse;
    const results: SearchResult[] = (data.organic ?? []).map((result) => ({
      title: result.title,
      url: result.link,
      snippet: result.snippet,
      publishedDate: result.date,
    }));

    // With a knowledge graph and room left under maxResults, put it first.
    const kg = data.knowledgeGraph;
    if (kg?.description && results.length < maxResults) {
      results.unshift({
        title: kg.title ?? 'Knowledge Graph',
        url: kg.source?.link ?? '',
        snippet: kg.description,
      });
    }

    return results;
  },

  statusMessages: {
    401: INVALID_KEY,
    403: INVALID_KEY,
    429: 'Serper API rate limit exceeded. Please try again later or upgrade your plan at serper.dev.',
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
