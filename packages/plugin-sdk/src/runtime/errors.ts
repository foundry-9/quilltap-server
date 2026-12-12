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
import { carryRuntimeMarker } from './marker';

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
  // Keeps SDK_RUNTIME_MARKER in a bundle that inlines the runtime (#574).
  carryRuntimeMarker();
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
 * The contract's error code an HTTP status means, or undefined when it means
 * none: 401 and 403 are `AUTH` (a key refused, or without permission), 404 is
 * `MODEL_NOT_FOUND`, 429 is `RATE_LIMIT`. Any other status (a malformed
 * request, a server error) has no code, and the host classifies it by its
 * message, as before.
 *
 * A refusal on content-moderation grounds is not told by its status: throw
 * `ModerationRejectionError` for one, whatever the status.
 *
 * @example
 * ```typescript
 * const code = errorCodeForStatus(response.status);
 * const message = `My API answered ${response.status}`;
 * throw code ? pluginError(code, message, { retryAfterMs: retryAfterMsFrom(response.headers) }) : new Error(message);
 * ```
 *
 * @since 1.1.0
 */
export function errorCodeForStatus(status: number): PluginErrorCode | undefined {
  switch (status) {
    case 401:
    case 403:
      return PLUGIN_ERROR_CODES.AUTH;
    case 404:
      return PLUGIN_ERROR_CODES.MODEL_NOT_FOUND;
    case 429:
      return PLUGIN_ERROR_CODES.RATE_LIMIT;
    default:
      return undefined;
  }
}

/** Headers to read a wait from: a fetch `Headers`, or anything with the same `get`. */
export interface RetryAfterHeaders {
  get(name: string): string | null | undefined;
}

/**
 * How long a server asked the caller to wait, in milliseconds, from its
 * `retry-after-ms` header or its `retry-after` header (seconds, or an HTTP
 * date); undefined when it said nothing usable. For `pluginError`'s
 * `retryAfterMs`.
 *
 * @param headers - The response's headers
 * @param now - The current time, for an HTTP date (default `Date.now()`)
 * @since 1.1.0
 */
export function retryAfterMsFrom(headers: RetryAfterHeaders | null | undefined, now: number = Date.now()): number | undefined {
  if (!headers) return undefined;
  const inMs = headers.get('retry-after-ms')?.trim();
  if (inMs && Number.isFinite(Number(inMs)) && Number(inMs) >= 0) return Number(inMs);
  const after = headers.get('retry-after')?.trim();
  if (!after) return undefined;
  if (/^\d+(\.\d+)?$/.test(after)) return Math.round(Number(after) * 1000);
  const date = Date.parse(after);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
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
