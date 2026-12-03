/**
 * llama.cpp Embedding Provider
 *
 * Talks to a `llama-server` started with `--embeddings` over its
 * `/v1/embeddings` route. That flag restricts the server to embedding work
 * (a chat request to it fails), so an embedding profile points at a second
 * server, not at the one a chat profile uses.
 *
 * Shapes and limits here were measured against build b12774.
 */

import { createPluginLogger } from '@quilltap/plugin-utils';
import type { EmbeddingOptions, EmbeddingProvider, EmbeddingResult } from './types';
import { buildHeaders, describeHttpError, fetchModelEntries, normalizeBaseUrl, readErrorBody } from './server-info';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/** How long one embedding request may take. */
const EMBEDDING_TIMEOUT_MS = 120_000;

/** How many times an over-long input is shortened before giving up. */
const MAX_TRUNCATION_ATTEMPTS = 4;

/**
 * Headroom when shortening by the server's own token counts: the cut is made
 * in characters, and tokens are not spread evenly through a text.
 */
const TRUNCATION_SAFETY = 0.9;

/**
 * Read the two numbers out of llama-server's "input is too large" error:
 * how many tokens were sent, and how many the server can take at once.
 *
 * LOAD-BEARING: an embedding server refuses any input longer than its
 * *physical batch size* (`--ubatch-size`, 512 tokens by default) — not its
 * context size. Measured: 452 tokens embed, 522 return a 500 reading
 * `input (522 tokens) is too large to process. increase the physical batch
 * size (current batch size: 512)`. There is no `truncate` option to ask for,
 * so the client has to shorten the text itself.
 */
export function parseInputTooLarge(message: string | undefined): { tokens: number; limit: number } | null {
  if (!message) return null;
  const match = /input \((\d+) tokens\) is too large[\s\S]*?batch size: (\d+)/i.exec(message);
  if (!match) return null;
  const tokens = Number(match[1]);
  const limit = Number(match[2]);
  return tokens > 0 && limit > 0 ? { tokens, limit } : null;
}

/**
 * Validate an embedding vector. A NaN component poisons cosine similarity
 * (every comparison becomes NaN) and breaks JSON serialization downstream, so
 * reject it here with a clear error rather than persist a corrupt vector.
 */
function assertFiniteEmbedding(embedding: unknown): asserts embedding is number[] {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error('No embedding returned from llama.cpp');
  }
  for (let i = 0; i < embedding.length; i++) {
    if (typeof embedding[i] !== 'number' || !Number.isFinite(embedding[i])) {
      throw new Error('llama.cpp returned a non-finite (NaN/Inf) embedding');
    }
  }
}

export class LlamaCppEmbeddingProvider implements EmbeddingProvider {
  private readonly baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  private async post(text: string, model: string, apiKey: string): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}/v1/embeddings`, {
        method: 'POST',
        headers: buildHeaders(apiKey, true),
        body: JSON.stringify({ model, input: text }),
        signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
      });
    } catch (error) {
      // A bare "fetch failed" tells the reader nothing about where to look.
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `No llama-server answered at ${this.baseUrl} (${reason}). Check that the embedding server is running and that the port matches its --port.`
      );
    }
  }

  /**
   * Generate an embedding for the given text.
   *
   * `options.dimensions` is not sent: llama-server ignores it and returns the
   * model's full vector (measured), and the host shortens vectors itself when
   * the profile asks for fewer dimensions.
   *
   * An input longer than the server can take in one batch is shortened and
   * retried, so a long passage is embedded by its opening rather than not at
   * all — the same result Ollama's `truncate: true` gives.
   */
  async generateEmbedding(
    text: string,
    model: string,
    apiKey: string,
    options?: EmbeddingOptions
  ): Promise<EmbeddingResult> {
    void options;

    if (!text || text.trim().length === 0) {
      throw new Error('Cannot embed empty input');
    }

    let input = text;
    for (let attempt = 0; ; attempt++) {
      const response = await this.post(input, model, apiKey);

      if (!response.ok) {
        const bodyText = await response.text();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(bodyText);
        } catch {
          // Not JSON; describeHttpError reports the raw text.
        }
        const tooLarge = parseInputTooLarge(readErrorBody(parsed)?.message);
        if (tooLarge && attempt < MAX_TRUNCATION_ATTEMPTS) {
          const keep = Math.max(1, Math.floor(input.length * (tooLarge.limit / tooLarge.tokens) * TRUNCATION_SAFETY));
          logger.warn('llama.cpp embedding input exceeds the server batch size; truncating and retrying', {
            context: 'LlamaCppEmbeddingProvider.generateEmbedding',
            model,
            inputTokens: tooLarge.tokens,
            batchSize: tooLarge.limit,
            fromChars: input.length,
            toChars: keep,
            hint: 'start llama-server with a larger --ubatch-size to embed longer passages whole',
          });
          input = input.slice(0, keep);
          continue;
        }
        const error = describeHttpError(response.status, bodyText);
        logger.error('llama.cpp embedding failed', {
          context: 'LlamaCppEmbeddingProvider.generateEmbedding',
          baseUrl: this.baseUrl,
          status: response.status,
          model,
          error: error.message,
        });
        throw error;
      }

      const data = await response.json();
      const embedding = Array.isArray(data.data) ? data.data[0]?.embedding : undefined;
      assertFiniteEmbedding(embedding);

      const promptTokens = typeof data.usage?.prompt_tokens === 'number' ? data.usage.prompt_tokens : undefined;
      logger.debug('llama.cpp embedding generated', {
        context: 'LlamaCppEmbeddingProvider.generateEmbedding',
        model,
        dimensions: embedding.length,
        promptTokens,
        truncated: input.length < text.length,
      });
      return {
        embedding,
        model,
        dimensions: embedding.length,
        ...(promptTokens !== undefined
          ? { usage: { promptTokens, totalTokens: data.usage.total_tokens ?? promptTokens } }
          : {}),
      };
    }
  }

  /**
   * Embed several texts. One request each: a batched request fails whole when
   * any one input is over the server's limit, which would lose the per-input
   * truncation above.
   */
  async generateBatchEmbeddings(
    texts: string[],
    model: string,
    apiKey: string,
    options?: EmbeddingOptions
  ): Promise<EmbeddingResult[]> {
    const results: EmbeddingResult[] = [];
    for (const text of texts) {
      results.push(await this.generateEmbedding(text, model, apiKey, options));
    }
    return results;
  }

  /** The models the server offers: one for a single-model server. */
  async getAvailableModels(apiKey: string): Promise<string[]> {
    try {
      const entries = await fetchModelEntries(this.baseUrl, apiKey);
      return entries.map((e) => e.id).filter((id): id is string => !!id);
    } catch (error) {
      logger.error('Failed to fetch llama.cpp models', {
        context: 'LlamaCppEmbeddingProvider.getAvailableModels',
        baseUrl: this.baseUrl,
      }, error instanceof Error ? error : undefined);
      return [];
    }
  }

  /** Whether the server is up and has finished loading its model. */
  async isAvailable(apiKey?: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        headers: buildHeaders(apiKey),
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
