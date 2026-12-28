/**
 * Best-effort extraction of a provider's reported finish reason from the raw
 * response object yielded on the final `done` stream chunk.
 *
 * The shape differs per provider; we sniff the well-known ones and fall back
 * to `null` for anything unrecognized. Result is the raw provider string —
 * callers shouldn't assume any normalization.
 */
export function extractFinishReason(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  // OpenAI Chat Completions, Z.AI, OpenRouter chat, OpenAI-compatible
  const choices = r.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const fr = first?.finish_reason;
    if (typeof fr === 'string') return fr;
    // OpenRouter's streamed raw response used the camelCase key before its
    // plugin learned to write both; still read it for older builds.
    const camel = first?.finishReason;
    if (typeof camel === 'string') return camel;
  }

  // Anthropic
  if (typeof r.stop_reason === 'string') return r.stop_reason;

  // Google: a prompt blocked before any candidate was made states why only in
  // `promptFeedback.blockReason` — the refusal outranks whatever else is here.
  const feedback = r.promptFeedback as Record<string, unknown> | undefined;
  if (feedback && typeof feedback.blockReason === 'string' && feedback.blockReason) {
    return feedback.blockReason;
  }

  // Google
  const candidates = r.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const first = candidates[0] as Record<string, unknown> | undefined;
    const fr = first?.finishReason;
    if (typeof fr === 'string') return fr;
  }

  // OpenAI Responses API, Grok Responses
  if (typeof r.status === 'string') return r.status;

  return null;
}

/**
 * Provider finish-reason strings that mean "the output was cut off because it
 * hit the token ceiling." Compared case-insensitively so Google's `MAX_TOKENS`,
 * Anthropic's `max_tokens`, OpenAI/OpenAI-compatible `length`, and the
 * Responses API's `max_output_tokens` (OpenAI and Grok, from
 * `incomplete_details.reason`) all match (#228). So does Anthropic's
 * `model_context_window_exceeded`: the reply ran into the end of the window.
 */
export function isTruncatedFinishReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const r = reason.toLowerCase();
  return r === 'max_tokens' || r === 'max_output_tokens' || r === 'length' || r === 'model_length'
    || r === 'model_context_window_exceeded';
}

/**
 * Providers whose every finished reply says why it stopped: OpenRouter puts its
 * upstreams' reasons in one vocabulary, and llama-server always sends one.
 * Generic OpenAI-compatible servers are left out, because some never do.
 */
const PROVIDERS_STATING_A_FINISH_REASON: ReadonlySet<string> = new Set(['OPENROUTER', 'LLAMA_CPP']);

/**
 * Whether a reply ended with no finish reason from a provider that always gives
 * one: the sign of a stream that a server or proxy closed partway (#1091). The
 * text may still be whole, so a caller keeps it and says that it may not be.
 *
 * False when there is no raw response to judge by.
 */
export function endedWithoutFinishReason(raw: unknown, provider: string | null | undefined): boolean {
  if (!provider || !PROVIDERS_STATING_A_FINISH_REASON.has(provider)) return false;
  if (!raw || typeof raw !== 'object') return false;
  return extractFinishReason(raw) === null;
}

/**
 * Bundled providers whose every finished reply comes with a raw response that
 * says why it ended.
 */
const PROVIDERS_FINISHING_WITH_A_REASON: ReadonlySet<string> = new Set([
  'ANTHROPIC', 'GOOGLE', 'GROK', 'LLAMA_CPP', 'OLLAMA', 'OPENAI', 'OPENROUTER',
]);

/**
 * Whether a reply's stream was closed before the model had finished, for the
 * decision to run a tool call written in its text. A missing raw response
 * counts: OpenAI's and Grok's placeholder ending has none, and an Ollama
 * stream that is cut has no final chunk at all.
 *
 * This is wider than {@link endedWithoutFinishReason}, which decides whether a
 * reply gets the "may be missing its ending" notice.
 */
export function closedBeforeFinishing(raw: unknown, provider: string | null | undefined): boolean {
  return !!provider && PROVIDERS_FINISHING_WITH_A_REASON.has(provider) && extractFinishReason(raw) === null;
}

/**
 * The provider's own refusal sentence from the raw response on the final
 * chunk, when it gave one: `choices[0].message.refusal`, the field OpenAI's
 * chat shape keeps it in (the OpenAI and Grok plugins write it there for a
 * refused Responses API call, streamed or not — #640). `null` when absent or
 * blank.
 *
 * The sentence is the provider's text and may quote the request: it belongs
 * in the operator's notice and the route trail, never a character's context.
 */
export function extractRefusalText(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const choices = (raw as Record<string, unknown>).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const message = (choices[0] as Record<string, unknown> | undefined)?.message as
    | Record<string, unknown>
    | undefined;
  const refusal = message?.refusal;
  if (typeof refusal !== 'string') return null;
  const trimmed = refusal.trim();
  return trimmed.length > 0 ? trimmed : null;
}
