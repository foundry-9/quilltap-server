/**
 * OpenAI Embedding Provider
 *
 * OpenAI's `/embeddings` endpoint through the SDK's shared OpenAI-style
 * embedding client (`createOpenAIStyleEmbeddingProvider`): every request
 * carries `Content-Type`, `Authorization` and the Quilltap User-Agent, is
 * bounded by the call-budget table (120 s per embedding call, 15 s for the
 * model list), every vector is checked for NaN and Infinity, and a refusal
 * carries the contract's error code. Supports text-embedding-3-small,
 * text-embedding-3-large and text-embedding-ada-002.
 */

import type { EmbeddingProvider } from '@quilltap/plugin-sdk';
import { createOpenAIStyleEmbeddingProvider } from '@quilltap/plugin-sdk/runtime';

/** OpenAI's API root. */
export const OPENAI_API_BASE = 'https://api.openai.com/v1';

/**
 * The OpenAI embedding provider for a base URL (OpenAI's own by default).
 * The model list is `GET /models` filtered to IDs that name an embedding
 * model; a failed or empty listing answers no models.
 */
export function createOpenAIEmbeddingProvider(baseUrl?: string): EmbeddingProvider {
  return createOpenAIStyleEmbeddingProvider({
    providerName: 'OpenAI',
    pluginName: 'qtap-plugin-openai',
    baseUrl: baseUrl || OPENAI_API_BASE,
    listModels: {
      path: '/models',
      filter: (id) => id.includes('embedding'),
      fallbackModelIds: [],
    },
  });
}
