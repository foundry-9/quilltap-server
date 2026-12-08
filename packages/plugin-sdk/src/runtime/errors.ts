/**
 * Errors a plugin throws so the host can tell what went wrong.
 *
 * The host reads `error.code` (one of the contract's `PLUGIN_ERROR_CODES`),
 * never the class: a plugin is its own module graph, so `instanceof` against
 * the host's copy of a class would always be false.
 *
 * @module @quilltap/plugin-sdk/runtime/errors
 */

import { PLUGIN_ERROR_CODES, type PluginErrorCode } from '@quilltap/plugin-sdk';

/** An `Error` carrying one of the contract's error codes. */
export interface PluginCodedError extends Error {
  readonly code: PluginErrorCode;
  /** How long the provider asked to wait before trying again, when it said. */
  readonly retryAfterMs?: number;
}

/** Options for {@link pluginError}. */
export interface PluginErrorOptions {
  /** The error this one reports, kept as the standard `cause`. */
  cause?: unknown;
  /** For `RATE_LIMIT`: how long the provider asked to wait, in milliseconds. */
  retryAfterMs?: number;
}

/**
 * Make an error the host classifies by its code.
 *
 * @example
 * ```typescript
 * import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
 * import { pluginError } from '@quilltap/plugin-sdk/runtime';
 *
 * if (response.status === 401) {
 *   throw pluginError(PLUGIN_ERROR_CODES.AUTH, 'The API key was refused');
 * }
 * ```
 */
export function pluginError(
  code: PluginErrorCode,
  message: string,
  options: PluginErrorOptions = {}
): PluginCodedError {
  const error = new Error(message, options.cause === undefined ? undefined : { cause: options.cause }) as Error & {
    code: PluginErrorCode;
    retryAfterMs?: number;
  };
  error.name = 'PluginError';
  error.code = code;
  if (options.retryAfterMs !== undefined) error.retryAfterMs = options.retryAfterMs;
  return error;
}

/**
 * Moderation rejection error
 *
 * Thrown when the provider declined a request on content-moderation grounds
 * (a safety filter, a content policy, a "sensitive content" stop) — as
 * distinct from any other failure. The host reroutes these to the user's
 * uncensored profile (the Concierge); it never reroutes a rate limit or an
 * auth failure, so a provider that can tell the difference **must** throw
 * this, or any error carrying `code: 'MODERATION_REJECTED'`.
 *
 * The host detects it by the `code` string, **never** by `instanceof`.
 */
export class ModerationRejectionError extends Error {
  public readonly code = PLUGIN_ERROR_CODES.MODERATION_REJECTED;

  constructor(
    message: string,
    /** The provider's HTTP status, when there was one. */
    public readonly statusCode?: number,
    /** The provider's own reason, when it gave one (e.g. `IMAGE_SAFETY`, `moderation_blocked`, `1301`). */
    public readonly providerReason?: string,
    /** The plugin that threw it. */
    public readonly pluginName?: string
  ) {
    super(message);
    this.name = 'ModerationRejectionError';
  }
}
