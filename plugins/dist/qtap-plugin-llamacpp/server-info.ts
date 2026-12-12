/**
 * What a llama-server says about itself, and the one place its HTTP details
 * live: the address a profile really means, the auth header, the error body.
 *
 * Every shape here was read off a running server (build b12774), not the
 * README alone — the two disagree in places and the server wins.
 */

import { callSignal, createPluginLogger, getQuilltapUserAgent, type CallKind } from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/** Where a llama-server listens when started with no `--port`. */
export const LLAMA_CPP_DEFAULT_BASE_URL = 'http://localhost:9931';

/**
 * How long a metadata lookup (`/health`, `/props`, `/v1/models`) may take: a
 * key check or a model list on a server on this machine answers at once or
 * not at all, so this is shorter than the SDK's 15-second budget for either
 * kind, and is passed as its override.
 */
export const METADATA_TIMEOUT_MS = 10_000;

/**
 * The server root a profile's Base URL names.
 *
 * llama-server serves its native routes (`/props`, `/health`) at the root and
 * the OpenAI ones under `/v1`. People arriving from the OpenAI-Compatible
 * provider paste the `/v1` form out of habit; both spellings mean the same
 * server, so the suffix is dropped rather than turned into a 404.
 */
export function normalizeBaseUrl(baseUrl: string | undefined): string {
  const url = (baseUrl || LLAMA_CPP_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  return url.replace(/\/v1$/i, '');
}

/** Request headers; the bearer token only when the profile holds a key. */
export function buildHeaders(apiKey: string | undefined, json = false): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': getQuilltapUserAgent() };
  if (json) headers['Content-Type'] = 'application/json';
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

/** The fields of a llama-server error body this plugin reads. */
export interface LlamaCppErrorBody {
  message: string;
  type?: string;
  code?: number;
  /** Present on `exceed_context_size_error`. */
  nPromptTokens?: number;
  /** Present on `exceed_context_size_error`. */
  nCtx?: number;
}

/**
 * Read `{ "error": { code, message, type, … } }` out of a parsed body, or
 * return null when the value is not a llama-server error.
 */
export function readErrorBody(parsed: unknown): LlamaCppErrorBody | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const error = (parsed as { error?: unknown }).error;
  if (typeof error === 'string') return { message: error };
  if (!error || typeof error !== 'object') return null;
  const e = error as Record<string, unknown>;
  return {
    message: typeof e.message === 'string' ? e.message : JSON.stringify(e),
    type: typeof e.type === 'string' ? e.type : undefined,
    code: typeof e.code === 'number' ? e.code : undefined,
    nPromptTokens: typeof e.n_prompt_tokens === 'number' ? e.n_prompt_tokens : undefined,
    nCtx: typeof e.n_ctx === 'number' ? e.n_ctx : undefined,
  };
}

/**
 * Turn a failed response into the Error the caller throws.
 *
 * The context-overflow case gets its own sentence because the server's remedy
 * ("try increasing it") points at a launch flag, and the fix a Quilltap user
 * can reach is the profile's Max Context.
 */
export function describeHttpError(status: number, bodyText: string): Error {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    // Not JSON — a proxy's HTML page, or an empty body. Use the text as-is.
  }
  const body = readErrorBody(parsed);
  if (body?.type === 'exceed_context_size_error') {
    const sizes =
      body.nPromptTokens && body.nCtx
        ? ` (${body.nPromptTokens} tokens sent, ${body.nCtx} available)`
        : '';
    return new Error(
      `llama.cpp API error: ${status} the prompt exceeds the context size the server was started with${sizes}. ` +
        'Lower Max Context on the connection profile to match, or restart llama-server with a larger --ctx-size.'
    );
  }
  if (body?.type === 'unavailable_error') {
    return new Error(`llama.cpp API error: ${status} ${body.message} (the server is still starting; try again shortly)`);
  }
  const detail = body?.message ?? bodyText.slice(0, 500);
  return new Error(`llama.cpp API error: ${status} ${detail}`);
}

/** `chat_template_caps` from `/props`: what the loaded model's template can do. */
export interface LlamaCppTemplateCaps {
  supports_tools?: boolean;
  supports_tool_calls?: boolean;
  supports_reasoning_effort?: boolean;
  reasoning_effort_levels?: string[];
}

/** The parts of `GET /props` this plugin reads. */
export interface LlamaCppProps {
  /** `"router"` when the server manages several models and has none of its own. */
  role?: string;
  model_alias?: string;
  model_path?: string;
  chat_template?: string;
  chat_template_caps?: LlamaCppTemplateCaps;
  modalities?: { vision?: boolean; audio?: boolean; video?: boolean };
  default_generation_settings?: { n_ctx?: number };
  build_info?: string;
}

/** One entry of `GET /v1/models`. */
export interface LlamaCppModelEntry {
  id?: string;
  architecture?: { input_modalities?: string[] };
  meta?: { n_ctx?: number; n_ctx_train?: number } | null;
}

/** How one request to a llama-server is made; see {@link llamaCppRequest}. */
export interface LlamaCppRequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  apiKey?: string;
  /** Sent as JSON; its presence also sets the JSON content type. */
  body?: unknown;
  /**
   * What the request is, whose budget from the SDK's call-budget table bounds
   * the whole exchange: a key check or a model list at
   * {@link METADATA_TIMEOUT_MS}, an embedding at the table's. Default
   * `modelList`. Ignored when `signal` is given.
   */
  call?: CallKind;
  /**
   * The caller's own signal, for a budget the table has no kind for: a chat
   * turn's (`LLMParams.requestTimeoutMs`) or a model-management command's.
   */
  signal?: AbortSignal;
  /**
   * Hand back a non-OK response instead of throwing its described error, for
   * a caller that reads the status itself or needs the raw error body.
   */
  allowErrorStatus?: boolean;
}

/**
 * This plugin's shorter budget for a call of this kind, passed to the SDK's
 * `callSignal` as its override: {@link METADATA_TIMEOUT_MS} for a key check
 * or a model list, none (the table's) for anything else.
 */
function shorterBudgetMs(call: CallKind): number | undefined {
  return call === 'keyCheck' || call === 'modelList' ? METADATA_TIMEOUT_MS : undefined;
}

/**
 * The one way this plugin talks to a llama-server: the auth header, the
 * timeout, a network failure turned into a sentence that names the server,
 * and a non-OK answer turned into {@link describeHttpError}'s.
 *
 * A wrapped abort keeps the original error's name (`AbortError` /
 * `TimeoutError`) so the host still recognises a timeout for what it is.
 */
export async function llamaCppRequest(
  baseUrl: string,
  path: string,
  options: LlamaCppRequestOptions = {}
): Promise<Response> {
  const { method = 'GET', apiKey, body, call = 'modelList', signal, allowErrorStatus = false } = options;
  logger.debug('llama-server request', { context: 'llamaCppRequest', baseUrl, method, path, budget: signal ? 'caller' : call });
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: buildHeaders(apiKey, body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: signal ?? callSignal(call, undefined, shorterBudgetMs(call)),
    });
  } catch (error) {
    // A bare "fetch failed" tells the reader nothing about where to look.
    const reason = error instanceof Error ? error.message : String(error);
    logger.debug('llama-server request failed before an answer', { context: 'llamaCppRequest', baseUrl, method, path, reason });
    const wrapped = new Error(
      `No llama-server answered at ${baseUrl} (${reason}). Check that it is running and that the port matches its --port.`,
      { cause: error }
    );
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      wrapped.name = error.name;
    }
    throw wrapped;
  }
  if (!response.ok && !allowErrorStatus) {
    logger.debug('llama-server answered with an error status', { context: 'llamaCppRequest', baseUrl, method, path, status: response.status });
    throw describeHttpError(response.status, await response.text());
  }
  return response;
}

async function getJson<T>(baseUrl: string, path: string, apiKey: string | undefined): Promise<T> {
  const response = await llamaCppRequest(baseUrl, path, { apiKey, call: 'modelList' });
  return (await response.json()) as T;
}

/** `GET /props` — the loaded model's context size, template and modalities. */
export function fetchProps(baseUrl: string, apiKey?: string): Promise<LlamaCppProps> {
  return getJson<LlamaCppProps>(baseUrl, '/props', apiKey);
}

/** `GET /v1/models` — one entry for a single-model server, many for a router. */
export async function fetchModelEntries(baseUrl: string, apiKey?: string): Promise<LlamaCppModelEntry[]> {
  const body = await getJson<{ data?: LlamaCppModelEntry[] }>(baseUrl, '/v1/models', apiKey);
  return Array.isArray(body.data) ? body.data : [];
}

/**
 * The ids of the models the server offers, for `getAvailableModels` on both
 * the chat and the embedding provider. Never throws: a server that cannot be
 * reached offers nothing, and the failure is logged.
 */
export async function listModelIds(baseUrl: string, apiKey?: string): Promise<string[]> {
  try {
    const entries = await fetchModelEntries(baseUrl, apiKey);
    const ids = entries.map((e) => e.id).filter((id): id is string => !!id);
    logger.debug('Listed llama.cpp models', { context: 'listModelIds', baseUrl, count: ids.length });
    return ids;
  } catch (error) {
    logger.error('Failed to fetch llama.cpp models', { context: 'listModelIds', baseUrl }, error instanceof Error ? error : undefined);
    return [];
  }
}

/**
 * Is the server there, and does it accept this key?
 *
 * `/health` is public, so it answers only the first half; `/v1/models` is
 * behind the key and answers the second. A server still loading its model is
 * reported as such rather than as a refusal — the address is right and the
 * wait is short. Returns false only for a rejected key; everything else that
 * goes wrong throws with a sentence the profile editor can show.
 */
export async function checkConnection(baseUrl: string, apiKey?: string): Promise<boolean> {
  const health = await llamaCppRequest(baseUrl, '/health', { apiKey, call: 'keyCheck', allowErrorStatus: true });
  if (health.status === 503) {
    throw new Error(
      `llama-server at ${baseUrl} is still loading its model. Give it a moment and try again.`
    );
  }
  if (!health.ok) {
    throw new Error(
      `${baseUrl} answered, but not as a llama-server (GET /health returned ${health.status}). Check the address.`
    );
  }

  const models = await llamaCppRequest(baseUrl, '/v1/models', { apiKey, call: 'keyCheck', allowErrorStatus: true });
  if (models.status === 401 || models.status === 403) return false;
  if (!models.ok) {
    throw describeHttpError(models.status, await models.text());
  }
  return true;
}
