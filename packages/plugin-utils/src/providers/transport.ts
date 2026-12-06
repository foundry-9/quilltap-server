/**
 * Transport helpers for providers that call `fetch` directly.
 *
 * Three pieces the local and HTTP-only provider plugins (llama.cpp, Ollama,
 * OpenRouter) each carried their own copy of:
 *
 * - {@link openWithFirstByteTimeout}: bound how long an endpoint may take to
 *   *start* answering, without cutting off a long streamed body.
 * - {@link resolveProfileTimeoutMs}: a connection profile's
 *   `request_timeout_seconds` option, in milliseconds.
 * - {@link assertFiniteEmbedding}: an embedding answer that is a non-empty
 *   array of finite numbers, or an error naming the provider.
 *
 * Nothing here imports a third-party package.
 *
 * @packageDocumentation
 */

import type { LLMParams } from '@quilltap/plugin-types';
import { DEFAULT_REQUEST_TIMEOUT_MS } from './request-budget';

/**
 * Open a request whose *first byte* is bounded by `budgetMs`, not its whole
 * exchange: the timer aborts `controller` if `open` has not settled in time,
 * and is cleared as soon as it does — once the response headers land, a
 * streamed body reads unbounded (the host's stall watchdog covers the body).
 * A signal covering the whole exchange would cut off a long generation
 * mid-answer; this is the same rule the OpenAI SDK applies to its own timeout.
 *
 * Pass your own `controller` when the stream must be able to hang up later
 * (abort it when the consumer leaves early); otherwise a fresh one is made.
 *
 * @param budgetMs - How long the endpoint may take to start answering
 * @param open - Makes the request with the given signal (e.g. a `fetch` call)
 * @param controller - The controller whose signal `open` is handed
 * @returns Whatever `open` resolves to
 */
export async function openWithFirstByteTimeout<T>(
  budgetMs: number,
  open: (signal: AbortSignal) => Promise<T>,
  controller: AbortController = new AbortController()
): Promise<T> {
  const firstByteTimer = setTimeout(() => controller.abort(), budgetMs);
  try {
    return await open(controller.signal);
  } finally {
    clearTimeout(firstByteTimer);
  }
}

/**
 * A connection profile's `request_timeout_seconds` option, in milliseconds.
 *
 * The number is the user's, per profile: a local server loading a large model
 * and reading a long prompt can outlast the shared default, while a small
 * model on a quiet machine should fail fast. A number or a numeric string is
 * read; anything absent, unparseable or not positive falls through to
 * `defaultMs`.
 *
 * @param params - LLM parameters carrying the profile's parameters
 * @param defaultMs - Budget when the profile names none
 * @returns The budget in milliseconds
 */
export function resolveProfileTimeoutMs(
  params: Pick<LLMParams, 'profileParameters'>,
  defaultMs: number = DEFAULT_REQUEST_TIMEOUT_MS
): number {
  const value = params.profileParameters?.request_timeout_seconds;
  const n = typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n * 1000 : defaultMs;
}

/**
 * Assert that an embedding answer is a non-empty array of finite numbers.
 *
 * A NaN or an Infinity stored in a vector poisons every similarity score it
 * is compared against, so the answer is refused rather than stored.
 *
 * @param embedding - The value the server answered with
 * @param providerName - Named in the error, e.g. `Ollama`
 * @throws Error when the answer is missing, empty or holds a non-finite value
 */
export function assertFiniteEmbedding(embedding: unknown, providerName: string): asserts embedding is number[] {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    throw new Error(`No embedding returned from ${providerName}`);
  }
  for (let i = 0; i < embedding.length; i++) {
    if (typeof embedding[i] !== 'number' || !Number.isFinite(embedding[i])) {
      throw new Error(`${providerName} returned a non-finite (NaN/Inf) embedding`);
    }
  }
}
