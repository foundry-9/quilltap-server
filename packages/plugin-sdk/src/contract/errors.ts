/**
 * Error codes a plugin may set on an error it throws.
 *
 * The host classifies a plugin's failure by the string in `error.code`, never
 * by `instanceof`: a plugin is loaded as its own module graph, so a class it
 * throws is never the class the host would compare against. Make such an
 * error with `pluginError(code, message)` from `@quilltap/plugin-sdk/runtime`;
 * a refusal on content-moderation grounds is `ModerationRejectionError`, which
 * carries `MODERATION_REJECTED`.
 *
 * An error with no code is classified as before, by its message.
 *
 * @module @quilltap/plugin-sdk/contract/errors
 */

export const PLUGIN_ERROR_CODES = {
  /** The provider declined the request on content-moderation grounds. */
  MODERATION_REJECTED: 'MODERATION_REJECTED',
  /** The API key was refused (missing, wrong, revoked, without permission). */
  AUTH: 'AUTH',
  /** The provider rate-limited the request. */
  RATE_LIMIT: 'RATE_LIMIT',
  /** The requested model does not exist or is not available to this key. */
  MODEL_NOT_FOUND: 'MODEL_NOT_FOUND',
  /** The provider could not be reached, or the connection failed. */
  NETWORK: 'NETWORK',
} as const;

/** One of {@link PLUGIN_ERROR_CODES}. */
export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[keyof typeof PLUGIN_ERROR_CODES];
