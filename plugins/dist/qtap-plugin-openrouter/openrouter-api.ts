/**
 * OpenRouter's model list and the headers every OpenRouter request carries.
 *
 * The model list is one `fetch` bounded by the call-budget table (15 s, no
 * retries; a key check that lists models takes the `keyCheck` budget).
 * Embeddings go through the SDK's shared OpenAI-style embedding client
 * (embedding-provider.ts); chat is a direct fetch in provider.ts. All share
 * these headers.
 */

import { callSignal, createPluginLogger, getQuilltapUserAgent, type CallKind } from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-openrouter');

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

/** One model as `GET /models` describes it, wire field names. */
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

async function getModelList(path: '/models', apiKey: string, call: CallKind, query = ''): Promise<OpenRouterModelEntry[]> {
  const response = await fetch(`${OPENROUTER_API_BASE}${path}${query}`, {
    method: 'GET',
    headers: openRouterHeaders(apiKey),
    signal: callSignal(call),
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

/** Narrows {@link listOpenRouterModels}. */
export interface OpenRouterModelListOptions {
  /**
   * The output type to list models for: OpenRouter's `output_modalities`
   * query parameter, which defaults to `text`. The image provider asks for
   * `image`, or a model that outputs only images is never listed (#639).
   */
  outputModalities?: 'text' | 'image';
}

/**
 * Every model `GET /models` lists for this key. With no `outputModalities`
 * that is every text-output model (OpenRouter's default), in one answer: with
 * neither `offset` nor `limit` the whole list comes back. Throws on a network
 * error, a timeout, an HTTP error or a malformed answer.
 *
 * @param call - The budget: `modelList` (default), or `keyCheck` when the
 *   listing is a key check
 */
export function listOpenRouterModels(
  apiKey: string,
  call: Extract<CallKind, 'modelList' | 'keyCheck'> = 'modelList',
  options: OpenRouterModelListOptions = {},
): Promise<OpenRouterModelEntry[]> {
  const query = options.outputModalities ? `?output_modalities=${encodeURIComponent(options.outputModalities)}` : '';
  return getModelList('/models', apiKey, call, query);
}
