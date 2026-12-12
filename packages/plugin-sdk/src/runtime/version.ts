/**
 * The Quilltap application version, for plugins.
 *
 * The version is one of the host's services. The host hands those over through
 * the contract's `provideHostServices` / `readHostServices`, the only place
 * that knows how they travel between the host and a plugin.
 *
 * @module @quilltap/plugin-sdk/runtime/version
 */

import { readHostServices } from '@quilltap/plugin-sdk';

/**
 * Get the Quilltap application version.
 *
 * Returns the version the host provided, or 'unknown' if there is none
 * (e.g., running outside of Quilltap).
 *
 * @returns The Quilltap version string (e.g., '3.3.0') or 'unknown'
 */
export function getQuilltapVersion(): string {
  return readHostServices().appVersion ?? 'unknown';
}

/**
 * Get the Quilltap User-Agent string for API requests.
 *
 * Returns a string in the format `Quilltap/{version}` suitable for
 * use as a User-Agent header or app identifier in API calls.
 *
 * @returns User-Agent string (e.g., 'Quilltap/3.3.0')
 *
 * @example
 * ```typescript
 * import { getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';
 *
 * const client = new OpenAI({
 *   apiKey,
 *   defaultHeaders: { 'User-Agent': getQuilltapUserAgent() },
 * });
 * ```
 */
export function getQuilltapUserAgent(): string {
  return `Quilltap/${getQuilltapVersion()}`;
}
