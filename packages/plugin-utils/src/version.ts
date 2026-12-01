/**
 * Quilltap Version Management
 *
 * Provides access to the Quilltap application version for plugins.
 *
 * The version is one of the host's services. The host hands those over through
 * `@quilltap/plugin-types` (`provideHostServices` / `readHostServices`), which
 * is the only place that knows how they travel between the host and a plugin's
 * own bundled copy of this package.
 *
 * @module @quilltap/plugin-utils/version
 */

import { provideHostServices, readHostServices } from '@quilltap/plugin-types';

/**
 * Inject the Quilltap application version.
 *
 * **Internal API - not for plugin use**
 *
 * @deprecated The host provides its services through `provideHostServices`
 * in `@quilltap/plugin-types`. Kept for callers that still use it; it does the
 * same thing.
 *
 * @param version - The Quilltap application version string (e.g., '3.3.0')
 */
export function __injectQuilltapVersion(version: string): void {
  provideHostServices({ appVersion: version });
}

/**
 * Clear the injected Quilltap version.
 *
 * Useful for testing or cleanup.
 *
 * @deprecated See {@link __injectQuilltapVersion}.
 */
export function __clearQuilltapVersion(): void {
  provideHostServices({ appVersion: undefined });
}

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
 * import { getQuilltapUserAgent } from '@quilltap/plugin-utils';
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
