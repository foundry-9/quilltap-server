/**
 * What an error inside an OpenRouter answer means.
 *
 * Once OpenRouter has answered HTTP 200, an upstream failure can only be told
 * in the body: a top-level `error` on a stream event, beside finish reason
 * `error`, or an `error` in a JSON answer, alone or beside partial content.
 * {@link failureInAnswer} is the one reader of all of them, for the chat's
 * stream and send and for pictures, so a broken answer is never taken for a
 * finished one.
 */

import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
import {
  createPluginLogger,
  errorCodeForStatus,
  ModerationRejectionError,
  pluginError,
  toModerationRejection,
} from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-openrouter');

const PLUGIN_NAME = 'qtap-plugin-openrouter';

/**
 * Refusal wording OpenRouter passes through from the routed model's own
 * moderation. Mirrors the host's refusal patterns, deliberately narrow: a
 * bare 400 or "try a different prompt" stays an ordinary error.
 */
export const REFUSAL_PATTERNS = [
  'content moderation',
  'content_policy',
  'content policy',
  'safety system',
  'rejected by content',
  'moderation_blocked',
  'responsible ai',
  'declined to generate',
  'blocked by safety',
  'prompt_blocked',
  'image_safety',
];

/** Upstream codes, as words, that mean a content refusal. */
const REFUSAL_CODES = ['content_filter', 'content_policy_violation', 'moderation_blocked'];

/** Upstream codes, as words, that mean "too often". */
const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(['rate_limit_exceeded', 'rate_limit_error']);

/** Upstream codes, as words, that mean the upstream failed, not the request. */
const UPSTREAM_FAULT_CODES: ReadonlySet<string> = new Set(['server_error', 'internal_server_error', 'api_error', 'overloaded_error', 'timeout']);

/** The most of an upstream's own error body to quote: the text is saved with a reply that broke off. */
const RAW_DETAIL_MAX = 300;

interface WireError {
  code?: unknown;
  message?: unknown;
  metadata?: { provider_name?: unknown; raw?: unknown; reasons?: unknown } | null;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return value && typeof value === 'object' ? JSON.stringify(value) : '';
}

/**
 * `<message> (<upstream>: <its own error>)`. OpenRouter's message is often only
 * "Provider returned error", and the host reads the upstream's words to know a
 * prompt that was too long. `metadata.flagged_input` quotes the prompt and is
 * left out.
 */
function describe(error: WireError): string {
  const message = textOf(error.message) || 'the provider stopped with an error and gave no details';
  const raw = textOf(error.metadata?.raw).slice(0, RAW_DETAIL_MAX);
  if (!raw || raw === message) return message;
  const upstream = textOf(error.metadata?.provider_name);
  return `${message} (${upstream ? `${upstream}: ` : ''}${raw})`;
}

/**
 * The thrown form of OpenRouter's `error` value. It carries a contract code
 * where the kind is known. An error with no matching code (a malformed or
 * too-long request, an empty account, a word this plugin does not know) stays
 * a plain error, which the host classifies by its words, as it does an HTTP
 * error with the same status.
 */
function errorFromWire(wire: unknown): Error {
  const error: WireError = wire && typeof wire === 'object' ? (wire as WireError) : { message: wire };
  const code = typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : '';
  const status = /^\d{3}$/.test(code) ? Number(code) : undefined;
  const detail = describe(error);
  const message = `OpenRouter API error: ${code ? `${code} - ` : ''}${detail}`;

  // Only a prompt stopped by moderation comes with the reasons it was flagged.
  const reasons = error.metadata?.reasons;
  if (Array.isArray(reasons) && reasons.length > 0) {
    return new ModerationRejectionError(message, status, reasons.map(String).join(', '), PLUGIN_NAME);
  }
  const rejection = toModerationRejection(
    { message, code: error.code, status },
    {
      pluginName: PLUGIN_NAME,
      providerName: 'OpenRouter',
      codes: REFUSAL_CODES,
      phrases: REFUSAL_PATTERNS,
      defaultReason: 'content refusal',
    },
  );
  if (rejection instanceof Error) return rejection;

  if (status !== undefined) {
    const known = status === 408 || status >= 500 ? PLUGIN_ERROR_CODES.NETWORK : errorCodeForStatus(status);
    return known ? pluginError(known, message) : new Error(message);
  }
  if (RATE_LIMIT_CODES.has(code)) return pluginError(PLUGIN_ERROR_CODES.RATE_LIMIT, message);
  if (UPSTREAM_FAULT_CODES.has(code) || (!code && !textOf(error.message))) {
    return pluginError(PLUGIN_ERROR_CODES.NETWORK, message);
  }
  return new Error(message);
}

/**
 * The failure an HTTP 200 body or one stream event reports, ready to throw, or
 * null when it reports none.
 *
 * @param answer - The parsed JSON body, or one parsed `data:` event
 * @param context - Where it was read, for the log
 */
export function failureInAnswer(answer: unknown, context: string): Error | null {
  if (!answer || typeof answer !== 'object') return null;
  const { error, choices } = answer as { error?: unknown; choices?: unknown };
  const choice = (Array.isArray(choices) ? choices[0] : undefined) as
    | { error?: unknown; finish_reason?: unknown }
    | null
    | undefined;
  const wire = error || choice?.error;
  if (!wire && choice?.finish_reason !== 'error') return null;

  const failure = errorFromWire(wire || {});
  logger.debug('OpenRouter reported an error inside an HTTP 200 answer', {
    context,
    code: (failure as { code?: unknown }).code,
    finishReason: choice?.finish_reason,
  });
  return failure;
}
