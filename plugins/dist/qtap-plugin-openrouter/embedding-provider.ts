/**
 * OpenRouter Embedding Provider
 *
 * OpenRouter's `/embeddings` endpoint answers in the OpenAI shape, so it goes
 * through the SDK's shared OpenAI-style embedding client
 * (`createOpenAIStyleEmbeddingProvider`): every request carries
 * `Content-Type`, `Authorization`, the Quilltap User-Agent and OpenRouter's
 * app attribution, is bounded by the call-budget table (120 s per embedding
 * call, 15 s for the model list), every vector is checked for NaN and
 * Infinity, and a refusal carries the contract's error code. The model list
 * is OpenRouter's `GET /embeddings/models`; a failed or empty listing answers
 * no models.
 */

import type { EmbeddingProvider } from '@quilltap/plugin-sdk';
import { createOpenAIStyleEmbeddingProvider } from '@quilltap/plugin-sdk/runtime';
import { OPENROUTER_API_BASE, openRouterHeaders } from './openrouter-api';

/** OpenRouter's attribution headers, which every request carries besides the standard three. */
function attributionHeaders(): Record<string, string> {
  const { 'HTTP-Referer': referer, 'X-Title': title } = openRouterHeaders('');
  return { 'HTTP-Referer': referer, 'X-Title': title };
}

/** The OpenRouter embedding provider. */
export function createOpenRouterEmbeddingProvider(): EmbeddingProvider {
  return createOpenAIStyleEmbeddingProvider({
    providerName: 'OpenRouter',
    pluginName: 'qtap-plugin-openrouter',
    baseUrl: OPENROUTER_API_BASE,
    listModels: { path: '/embeddings/models', fallbackModelIds: [] },
    extraHeaders: attributionHeaders(),
  });
}
