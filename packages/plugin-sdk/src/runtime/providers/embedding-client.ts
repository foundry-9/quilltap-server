/**
 * One embedding client for OpenAI-style `/embeddings` endpoints.
 *
 * `POST {baseUrl}/embeddings` with `{ model, input, dimensions? }`, answered
 * with `{ data: [{ embedding }], usage? }`. Every request carries
 * `Content-Type`, `Authorization` and the Quilltap User-Agent, is bounded by
 * the `embedding` budget (model lists by `modelList`), and every vector is
 * checked for NaN and Infinity before it is handed back. A refusal is an
 * error with one of the contract's codes: 401 and 403 `AUTH`, 429
 * `RATE_LIMIT`, 404 `MODEL_NOT_FOUND`, no answer at all `NETWORK`. A 200 whose
 * body holds an `error`, no list of vectors, or another number of vectors than
 * the texts sent is a failure too, with the service's own words where it gave
 * any.
 *
 * `fetch`-based; nothing here imports a third-party package.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/embedding-client
 */

import {
  PLUGIN_ERROR_CODES,
  type EmbeddingOptions,
  type EmbeddingProvider,
  type EmbeddingResult,
} from '@quilltap/plugin-sdk';
import { errorCodeForStatus, pluginError } from '../errors';
import { createPluginLogger } from '../logging/plugin-logger';
import { getQuilltapUserAgent } from '../version';
import { callSignal } from './call-budget';
import { assertFiniteEmbedding } from './transport';

/** How to list a provider's embedding models. */
export interface EmbeddingModelListing {
  /** The path under the base URL (`/embedding-models`). */
  path: string;
  /** Keeps only the IDs that are embedding models, when the listing has others. */
  filter?: (id: string) => boolean;
  /** Answered when the listing fails, is refused, or lists nothing. Without it a failure throws. */
  fallbackModelIds?: readonly string[];
}

/** What {@link createOpenAIStyleEmbeddingProvider} needs. */
export interface OpenAIStyleEmbeddingConfig {
  /** The provider's name, for messages and logs (`NanoGPT`). */
  providerName: string;
  /** The plugin, for its log lines (`qtap-plugin-nanogpt`). */
  pluginName: string;
  /** The API root, without a trailing slash (`https://nano-gpt.com/api/v1`). */
  baseUrl: string;
  /** The embeddings path under the base URL. Default `/embeddings`. */
  embeddingsPath?: string;
  /** How to list models; without it the provider has no `getAvailableModels`. */
  listModels?: EmbeddingModelListing;
  /** Headers every request carries besides the three standard ones. */
  extraHeaders?: Record<string, string>;
}

interface EmbeddingsAnswer {
  data: Array<{ embedding?: unknown }>;
  usage?: { prompt_tokens?: number; total_tokens?: number };
}

/**
 * Why a request got no answer. `fetch` says only "fetch failed" and keeps the
 * reason (the socket code, the addresses it tried) on `cause`, so the cause is
 * added in brackets when it has something to say.
 */
function noAnswerReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause as { code?: unknown; message?: unknown } | null | undefined;
  if (!cause || typeof cause !== 'object') return error.message;
  // An AggregateError (every address refused) has a code and an empty message.
  const details = [cause.code, cause.message].filter((part): part is string => typeof part === 'string' && part !== '');
  return details.length > 0 ? `${error.message} (${details.join(': ')})` : error.message;
}

/** What a gateway reported in the body of a 200: its words, and a status it gave as `code`. */
function errorInAnswer(error: unknown): { reason: string; status?: number } {
  const { message, code } = (typeof error === 'object' && error ? error : { message: error }) as {
    message?: unknown;
    code?: unknown;
  };
  return {
    reason: (typeof message === 'string' && message.trim()) || 'the service reported an error and gave no details',
    status: /^\d{3}$/.test(String(code)) ? Number(code) : undefined,
  };
}

/** Seconds or an HTTP date in `Retry-After`, as milliseconds. */
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/**
 * An `EmbeddingProvider` for an OpenAI-style embeddings endpoint.
 *
 * @param config - The provider's name, base URL and listing
 * @returns The provider
 */
export function createOpenAIStyleEmbeddingProvider(config: OpenAIStyleEmbeddingConfig): EmbeddingProvider {
  const { providerName, baseUrl } = config;
  const log = createPluginLogger(config.pluginName);
  const embeddingsUrl = `${baseUrl}${config.embeddingsPath ?? '/embeddings'}`;

  const headers = (apiKey: string, json: boolean): Record<string, string> => ({
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': getQuilltapUserAgent(),
    ...(config.extraHeaders ?? {}),
  });

  /** POST the input; the answer, or an error naming the provider and carrying a code. */
  async function embed(input: string | string[], model: string, apiKey: string, options: EmbeddingOptions | undefined, what: string): Promise<EmbeddingsAnswer> {
    const payload: Record<string, unknown> = { model, input };
    // Only when asked: not every model takes a dimension count.
    if (options?.dimensions) payload.dimensions = options.dimensions;
    const context = `${providerName}Embeddings.${Array.isArray(input) ? 'generateBatchEmbeddings' : 'generateEmbedding'}`;
    log.debug(`${providerName} ${what} request`, { context, model, inputs: Array.isArray(input) ? input.length : 1 });

    let response: Response;
    try {
      response = await fetch(embeddingsUrl, {
        method: 'POST',
        headers: headers(apiKey, true),
        body: JSON.stringify(payload),
        signal: callSignal('embedding'),
      });
    } catch (error) {
      const reason = noAnswerReason(error);
      log.error(`${providerName} ${what} failed`, { context, error: reason });
      throw pluginError(PLUGIN_ERROR_CODES.NETWORK, `${providerName} ${what} failed: ${reason}`, { cause: error });
    }

    const fail = (reason: string, status?: number): Error => {
      log.error(`${providerName} ${what} failed`, { context, status: response.status, reportedStatus: status, error: reason });
      const message = `${providerName} ${what} failed: ${reason}`;
      const code = status === undefined ? undefined : errorCodeForStatus(status);
      if (!code) return new Error(message);
      return pluginError(code, message, code === PLUGIN_ERROR_CODES.RATE_LIMIT ? { retryAfterMs: retryAfterMs(response) } : {});
    };

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      throw fail(body.error?.message || response.statusText, response.status);
    }

    // A gateway can answer 200 and report the failure in the body.
    const answer = (await response.json()) as (Partial<EmbeddingsAnswer> & { error?: unknown }) | null;
    if (answer?.error) {
      const { reason, status } = errorInAnswer(answer.error);
      throw fail(reason, status);
    }
    if (!Array.isArray(answer?.data)) throw fail('the answer held no embeddings');
    // The caller pairs vectors with texts by position.
    if (Array.isArray(input) && answer.data.length !== input.length) {
      throw fail(`${input.length} texts were sent and ${answer.data.length} embeddings came back`);
    }
    return answer as EmbeddingsAnswer;
  }

  function result(embedding: unknown, model: string, answer: EmbeddingsAnswer): EmbeddingResult {
    assertFiniteEmbedding(embedding, providerName);
    return {
      embedding,
      model,
      dimensions: embedding.length,
      usage: answer.usage
        ? { promptTokens: answer.usage.prompt_tokens ?? 0, totalTokens: answer.usage.total_tokens ?? 0 }
        : undefined,
    };
  }

  const provider: EmbeddingProvider = {
    async generateEmbedding(text, model, apiKey, options) {
      const answer = await embed(text, model, apiKey, options, 'embedding');
      return result(answer.data[0]?.embedding, model, answer);
    },

    async generateBatchEmbeddings(texts, model, apiKey, options) {
      const answer = await embed(texts, model, apiKey, options, 'batch embedding');
      return answer.data.map((item) => result(item.embedding, model, answer));
    },
  };

  const listing = config.listModels;
  if (listing) {
    const fallback = (reason: string): string[] => {
      if (!listing.fallbackModelIds) throw new Error(`${providerName} embedding model listing failed: ${reason}`);
      log.debug(`${providerName} embedding models: answering the built-in list`, {
        context: `${providerName}Embeddings.getAvailableModels`,
        reason,
      });
      return [...listing.fallbackModelIds];
    };

    provider.getAvailableModels = async (apiKey: string) => {
      const context = `${providerName}Embeddings.getAvailableModels`;
      try {
        const response = await fetch(`${baseUrl}${listing.path}`, {
          headers: headers(apiKey, false),
          signal: callSignal('modelList'),
        });
        if (!response.ok) return fallback(`HTTP ${response.status}`);
        const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
        const ids = Array.isArray(data.data)
          ? data.data.map((m) => m.id).filter((id): id is string => typeof id === 'string')
          : [];
        const models = listing.filter ? ids.filter(listing.filter) : ids;
        log.debug(`Listed ${providerName} embedding models`, { context, count: models.length });
        return models.length > 0 ? models : fallback('none listed');
      } catch (error) {
        if (!listing.fallbackModelIds) throw error;
        log.error(`Failed to fetch ${providerName} embedding models`, { context }, error instanceof Error ? error : undefined);
        return [...listing.fallbackModelIds];
      }
    };

    provider.isAvailable = async (apiKey?: string) => {
      if (!apiKey) return false;
      try {
        const models = await provider.getAvailableModels!(apiKey);
        return models.length > 0;
      } catch {
        return false;
      }
    };
  }

  return provider;
}
