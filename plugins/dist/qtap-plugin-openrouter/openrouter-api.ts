/**
 * OpenRouter's non-chat REST calls: the model list, the embedding model list
 * and embeddings.
 *
 * Each is one `fetch` bounded by `buildRequestAbortSignal({})` (the default
 * five-minute budget, no retries), in place of the OpenRouter SDK client
 * whose calls had no time limit and retried server errors (#484). Chat is
 * already a direct fetch in provider.ts and shares these headers.
 */

import { buildRequestAbortSignal, createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-utils';

const logger = createPluginLogger('qtap-plugin-openrouter');

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

/** One model as `GET /models` (and `GET /embeddings/models`) describes it, wire field names. */
export interface OpenRouterModelEntry {
  id: string;
  name?: string;
  context_length?: number | null;
  pricing?: Record<string, unknown> | null;
  architecture?: {
    modality?: string | null;
    input_modalities?: string[] | null;
    output_modalities?: string[] | null;
    [key: string]: unknown;
  } | null;
  supported_parameters?: string[] | null;
  [key: string]: unknown;
}

/** The OpenAI-shaped answer of `POST /embeddings`. */
export interface OpenRouterEmbeddingsResponse {
  model: string;
  data: Array<{ embedding: number[] | string; index?: number }>;
  usage?: {
    prompt_tokens: number;
    total_tokens: number;
    cost?: number;
  };
}

/** The headers every OpenRouter request carries: the key, the app attribution and the User-Agent. */
export function openRouterHeaders(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    'HTTP-Referer': process.env.BASE_URL || 'http://localhost:3000',
    'X-Title': 'Quilltap',
    'User-Agent': getQuilltapUserAgent(),
  };
}

async function assertOk(response: Response, what: string): Promise<void> {
  if (response.ok) return;
  const errorText = await response.text().catch(() => '');
  logger.error('OpenRouter API error', { context: what, status: response.status, error: errorText });
  throw new Error(`OpenRouter API error: ${response.status} - ${errorText}`);
}

async function getModelList(path: '/models' | '/embeddings/models', apiKey: string): Promise<OpenRouterModelEntry[]> {
  const response = await fetch(`${OPENROUTER_API_BASE}${path}`, {
    method: 'GET',
    headers: openRouterHeaders(apiKey),
    signal: buildRequestAbortSignal({}),
  });
  await assertOk(response, `GET ${path}`);
  const payload = (await response.json()) as { data?: unknown };
  if (!Array.isArray(payload?.data)) {
    throw new Error(`OpenRouter ${path} response had no data array`);
  }
  const models = (payload.data as OpenRouterModelEntry[]).filter((m) => typeof m?.id === 'string');
  logger.debug('Fetched OpenRouter model list', { context: `GET ${path}`, count: models.length });
  return models;
}

/**
 * Every model `GET /models` lists for this key (an unfiltered call lists every
 * text-output model in one answer). Throws on a network error, a timeout, an
 * HTTP error or a malformed answer.
 */
export function listOpenRouterModels(apiKey: string): Promise<OpenRouterModelEntry[]> {
  return getModelList('/models', apiKey);
}

/** Every embedding model `GET /embeddings/models` lists. Throws as {@link listOpenRouterModels}. */
export function listOpenRouterEmbeddingModels(apiKey: string): Promise<OpenRouterModelEntry[]> {
  return getModelList('/embeddings/models', apiKey);
}

/**
 * `POST /embeddings` for one text or a batch. Throws on a network error, a
 * timeout, an HTTP error or an answer with no data array.
 */
export async function createOpenRouterEmbeddings(
  apiKey: string,
  request: { input: string | string[]; model: string; dimensions?: number },
): Promise<OpenRouterEmbeddingsResponse> {
  logger.debug('OpenRouter embeddings request', {
    context: 'POST /embeddings',
    model: request.model,
    inputs: Array.isArray(request.input) ? request.input.length : 1,
    dimensions: request.dimensions,
  });
  const response = await fetch(`${OPENROUTER_API_BASE}/embeddings`, {
    method: 'POST',
    headers: openRouterHeaders(apiKey),
    body: JSON.stringify({
      input: request.input,
      model: request.model,
      ...(request.dimensions !== undefined ? { dimensions: request.dimensions } : {}),
    }),
    signal: buildRequestAbortSignal({}),
  });
  await assertOk(response, 'POST /embeddings');
  const payload = (await response.json()) as OpenRouterEmbeddingsResponse;
  if (!Array.isArray(payload?.data)) {
    throw new Error('OpenRouter embeddings response had no data array');
  }
  return payload;
}
