/**
 * What a llama-server says about itself, and the one place its HTTP details
 * live: the address a profile really means, the auth header, the error body.
 *
 * Every shape here was read off a running server (build b12774), not the
 * README alone — the two disagree in places and the server wins.
 */

import { getQuilltapUserAgent } from '@quilltap/plugin-utils';

/** Where a llama-server listens when started with no `--port`. */
export const LLAMA_CPP_DEFAULT_BASE_URL = 'http://localhost:9931';

/** How long a metadata lookup (`/health`, `/props`, `/v1/models`) may take. */
const METADATA_TIMEOUT_MS = 10_000;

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

async function getJson<T>(url: string, apiKey: string | undefined): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: buildHeaders(apiKey),
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
  } catch (error) {
    // A bare "fetch failed" tells the reader nothing about where to look.
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No llama-server answered at ${new URL(url).origin} (${reason}). Check that it is running and that the port matches its --port.`
    );
  }
  if (!response.ok) {
    throw describeHttpError(response.status, await response.text());
  }
  return (await response.json()) as T;
}

/** `GET /props` — the loaded model's context size, template and modalities. */
export function fetchProps(baseUrl: string, apiKey?: string): Promise<LlamaCppProps> {
  return getJson<LlamaCppProps>(`${baseUrl}/props`, apiKey);
}

/** `GET /v1/models` — one entry for a single-model server, many for a router. */
export async function fetchModelEntries(baseUrl: string, apiKey?: string): Promise<LlamaCppModelEntry[]> {
  const body = await getJson<{ data?: LlamaCppModelEntry[] }>(`${baseUrl}/v1/models`, apiKey);
  return Array.isArray(body.data) ? body.data : [];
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
  let health: Response;
  try {
    health = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      headers: buildHeaders(apiKey),
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `No llama-server answered at ${baseUrl} (${reason}). Check that it is running and that the port matches its --port.`
    );
  }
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

  const models = await fetch(`${baseUrl}/v1/models`, {
    method: 'GET',
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
  });
  if (models.status === 401 || models.status === 403) return false;
  if (!models.ok) {
    throw describeHttpError(models.status, await models.text());
  }
  return true;
}
