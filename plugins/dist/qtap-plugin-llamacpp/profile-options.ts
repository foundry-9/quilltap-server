/**
 * llama.cpp profile parameters — the one answer to "what can a connection
 * profile set on a llama-server request?"
 *
 * llama-server takes its sampler settings as flat top-level keys on
 * `/v1/chat/completions`, beside the OpenAI ones. Thinking is the exception:
 * it is switched in up to three places at once (see {@link applyThinking}),
 * and a couple of keys are read for control and never reach the wire.
 *
 * Anything a profile may set is listed here, and everything else is dropped —
 * `model`, `messages`, `stream` and `tools` must stay unreachable from a
 * profile's free-form `parameters` blob.
 */

import { applyProfileParameters } from '@quilltap/plugin-utils';
import type { LLMParams } from './types';

/**
 * Keys forwarded verbatim at the top level of the request body.
 *
 * `chat_template_kwargs` comes first because {@link applyThinking} merges into
 * it afterwards and should see whatever the profile set for the object itself.
 *
 * The keys with no field in the options schema (`repeat_last_n`, the `dry_*`
 * and `dynatemp_*` tails, the Mirostat tuning pair, `id_slot`, `cache_prompt`)
 * are deliberately hand-set territory; the allow-list is what makes that
 * possible.
 */
export const LLAMA_CPP_PROFILE_PARAM_ALLOWLIST = [
  'chat_template_kwargs',
  'top_k',
  'min_p',
  'typical_p',
  'top_n_sigma',
  'repeat_penalty',
  'repeat_last_n',
  'presence_penalty',
  'frequency_penalty',
  'dry_multiplier',
  'dry_base',
  'dry_allowed_length',
  'dry_penalty_last_n',
  'xtc_probability',
  'xtc_threshold',
  'dynatemp_range',
  'dynatemp_exponent',
  'mirostat',
  'mirostat_tau',
  'mirostat_eta',
  'seed',
  'cache_prompt',
  'id_slot',
] as const;

/**
 * Keys the provider reads for control and never forwards as-is:
 * `enable_thinking`, `reasoning_effort` and `thinking_budget_tokens` are
 * resolved together by {@link applyThinking}, and `request_timeout_seconds`
 * sets the client's wait for the server to start answering.
 */
export const LLAMA_CPP_CONTROL_PARAMS = [
  'enable_thinking',
  'reasoning_effort',
  'thinking_budget_tokens',
  'request_timeout_seconds',
] as const;

/** Keys llama-server types as numbers; a hand-edited profile may hold strings. */
const NUMERIC_PARAMS = new Set<string>([
  'top_k',
  'min_p',
  'typical_p',
  'top_n_sigma',
  'repeat_penalty',
  'repeat_last_n',
  'presence_penalty',
  'frequency_penalty',
  'dry_multiplier',
  'dry_base',
  'dry_allowed_length',
  'dry_penalty_last_n',
  'xtc_probability',
  'xtc_threshold',
  'dynatemp_range',
  'dynatemp_exponent',
  'mirostat',
  'mirostat_tau',
  'mirostat_eta',
  'seed',
  'id_slot',
]);

/**
 * Reasoning levels `llama-server --reasoning-effort` names. A template that
 * understands fewer of them publishes its own list in `/props`
 * (`chat_template_caps.reasoning_effort_levels`); one that understands none
 * ignores the value, which was confirmed against b12774.
 */
export const LLAMA_CPP_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Default wait, in seconds, when the profile names none. Matches
 * `DEFAULT_REQUEST_TIMEOUT_MS` in @quilltap/plugin-utils — restated here in the
 * unit the profile field uses, and exported so the options schema in index.ts
 * advertises the same number the provider actually applies.
 */
export const DEFAULT_REQUEST_TIMEOUT_SECONDS = 300;

function toFiniteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** Whether the profile has switched thinking on. Off unless it says so. */
export function isThinkingEnabled(params: LLMParams): boolean {
  const value = params.profileParameters?.enable_thinking;
  return value === true || value === 'true';
}

/**
 * Resolve the profile's `request_timeout_seconds` option into milliseconds.
 *
 * This bounds only the wait for the server to *accept* the request — time
 * spent queued behind a busy slot, or behind a router loading the model. Once
 * the stream opens, prompt processing reports its own progress and the host's
 * stall watchdog takes over. Anything absent, unparseable or non-positive
 * falls through to the default.
 */
export function resolveProfileTimeoutMs(params: LLMParams): number {
  const n = toFiniteNumber(params.profileParameters?.request_timeout_seconds);
  return n !== undefined && n > 0 ? n * 1000 : DEFAULT_REQUEST_TIMEOUT_SECONDS * 1000;
}

function normalizeParam(key: string, value: unknown): unknown | undefined {
  // There is no JSON field type in the options schema, so the object form can
  // only come from a hand-edited profile. Accept the string spelling of it —
  // the server takes a string here without complaint and then ignores it
  // (measured on b12774), which is the silent no-op this guards against.
  if (key === 'chat_template_kwargs') {
    if (typeof value === 'string') {
      try {
        const parsed: unknown = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  }
  if (NUMERIC_PARAMS.has(key)) return toFiniteNumber(value);
  if (key === 'cache_prompt') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return undefined;
  }
  return value;
}

/**
 * Write the profile's thinking choice into the request body.
 *
 * LOAD-BEARING: thinking is switched in more than one place because no single
 * switch reaches every model, all measured against llama-server b12774:
 *
 * - `chat_template_kwargs.enable_thinking` is the template's own variable.
 *   Qwen-family templates obey it; templates that never read it ignore it.
 * - `thinking_budget_tokens: 0` is the server's switch. It ends the reasoning
 *   block at once whatever the template wanted, which is what turns thinking
 *   off for a model whose template has no variable for it.
 * - `reasoning_effort` is read by the server and, for templates that take a
 *   level, by the template — so it is sent both flat and inside the kwargs.
 *
 * Off is the default, as it is for Ollama: reasoning tokens are spent out of
 * the same `max_tokens` as the answer, so a background task with a small
 * output cap on a thinking model would otherwise come back empty.
 */
export function applyThinking(body: Record<string, unknown>, params: LLMParams): void {
  const existing = body.chat_template_kwargs;
  const kwargs: Record<string, unknown> =
    existing && typeof existing === 'object' ? { ...(existing as Record<string, unknown>) } : {};

  if (!isThinkingEnabled(params)) {
    kwargs.enable_thinking = false;
    body.chat_template_kwargs = kwargs;
    body.thinking_budget_tokens = 0;
    return;
  }

  kwargs.enable_thinking = true;

  const effort = params.profileParameters?.reasoning_effort;
  if (typeof effort === 'string' && (LLAMA_CPP_REASONING_EFFORTS as readonly string[]).includes(effort)) {
    kwargs.reasoning_effort = effort;
    body.reasoning_effort = effort;
  }

  const budget = toFiniteNumber(params.profileParameters?.thinking_budget_tokens);
  if (budget !== undefined && budget > 0) {
    body.thinking_budget_tokens = Math.floor(budget);
  }

  body.chat_template_kwargs = kwargs;
}

/**
 * Apply the profile's parameters to a llama-server request body, in place:
 * the allow-listed sampler keys first, then the thinking choice on top.
 */
export function applyLlamaCppProfileParameters(body: Record<string, unknown>, params: LLMParams): void {
  applyProfileParameters(body, params, LLAMA_CPP_PROFILE_PARAM_ALLOWLIST, (key, value) =>
    normalizeParam(key, value)
  );
  applyThinking(body, params);
}
