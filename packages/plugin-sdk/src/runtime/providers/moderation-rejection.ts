/**
 * Telling a content refusal from any other failure.
 *
 * The host reroutes a request the provider refused on content grounds to the
 * user's uncensored profile (the Concierge), and nothing else; it reads the
 * error's `code`. {@link toModerationRejection} is the one place a provider
 * plugin turns its SDK's or its server's refusal into a
 * `ModerationRejectionError`, from the codes and wording that provider uses.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/moderation-rejection
 */

import { ModerationRejectionError } from '../errors';
import { createPluginLogger } from '../logging/plugin-logger';

/** How one provider says "refused on content grounds". */
export interface ModerationRejectionRule {
  /** The plugin, for the error and the log (`qtap-plugin-z-ai`). */
  pluginName: string;
  /** The provider's name, for the default message (`Z.AI`). */
  providerName: string;
  /**
   * The error's message when the provider gave none. Default
   * `<providerName> refused this request on content grounds`.
   */
  message?: string;
  /** The provider's codes (string or number, read from `code` or `error.code`) that mean a refusal. */
  codes?: readonly string[];
  /** Words in the error's message, compared in lower case, that mean a refusal. */
  phrases?: readonly string[];
  /** Patterns the error's message matches when it is a refusal. */
  patterns?: readonly RegExp[];
  /** The provider's reason to record when the error carries no code. */
  defaultReason?: string;
}

/**
 * The error as a `ModerationRejectionError` when it is the provider's content
 * refusal, by its code or its wording; any other error exactly as thrown.
 *
 * @param error - What the provider's call threw
 * @param rule - How this provider says "refused on content grounds"
 * @returns A `ModerationRejectionError`, or `error` unchanged
 */
export function toModerationRejection(error: unknown, rule: ModerationRejectionRule): unknown {
  if (!error || typeof error !== 'object') return error;
  const err = error as { code?: unknown; status?: unknown; message?: unknown; error?: { code?: unknown } };
  const rawCode = err.code ?? err.error?.code;
  const code = typeof rawCode === 'number' || typeof rawCode === 'string' ? String(rawCode) : undefined;
  const message = typeof err.message === 'string' ? err.message : '';
  const lowered = message.toLowerCase();

  const byCode = code !== undefined && (rule.codes ?? []).includes(code);
  const byPhrase = (rule.phrases ?? []).some((phrase) => lowered.includes(phrase.toLowerCase()));
  const byPattern = (rule.patterns ?? []).some((pattern) => pattern.test(message));
  if (!byCode && !byPhrase && !byPattern) return error;

  createPluginLogger(rule.pluginName).debug('Provider refused the request on content grounds', {
    context: 'toModerationRejection',
    provider: rule.providerName,
    code,
    matchedBy: byCode ? 'code' : byPhrase ? 'phrase' : 'pattern',
  });
  return new ModerationRejectionError(
    message || rule.message || `${rule.providerName} refused this request on content grounds`,
    typeof err.status === 'number' ? err.status : undefined,
    code ?? rule.defaultReason,
    rule.pluginName
  );
}
