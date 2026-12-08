/**
 * NanoGPT Embedding Provider
 *
 * Text embeddings through NanoGPT's OpenAI-compatible embeddings route,
 * `POST /api/v1/embeddings`, on the SDK's shared embedding client. Model
 * discovery goes through NanoGPT's dedicated `GET /api/v1/embedding-models`
 * listing, and falls back to the curated static IDs when that fails or
 * lists nothing.
 */

import type { EmbeddingProvider } from '@quilltap/plugin-sdk';
import { createOpenAIStyleEmbeddingProvider } from '@quilltap/plugin-sdk/runtime';
import { NANOGPT_BASE_URL, STATIC_EMBEDDING_MODELS } from './models';

/**
 * NanoGPT's embedding provider, at the gateway root or at a profile's own
 * Base URL when it names one.
 *
 * @param baseUrl - The profile's Base URL, if any
 */
export function createNanoGPTEmbeddingProvider(baseUrl?: string): EmbeddingProvider {
  return createOpenAIStyleEmbeddingProvider({
    providerName: 'NanoGPT',
    pluginName: 'qtap-plugin-nanogpt',
    baseUrl: baseUrl || NANOGPT_BASE_URL,
    listModels: {
      path: '/embedding-models',
      fallbackModelIds: STATIC_EMBEDDING_MODELS.map((m) => m.id),
    },
  });
}
