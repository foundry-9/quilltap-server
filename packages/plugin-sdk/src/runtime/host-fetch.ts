/**
 * The host's guarded fetch, for URLs a plugin did not choose.
 *
 * A URL a model or a user handed a plugin (curl's target, an image a provider
 * links to) must not reach a private address, by name, literal or redirect.
 * The host holds the one address classifier and the one fetch loop that
 * enforces that (`safeFetch`), and lends it as a host service; this is the
 * plugin's door to it. A plugin never resolves a name or classifies an
 * address itself.
 *
 * @module @quilltap/plugin-sdk/runtime/host-fetch
 */

import {
  readHostServices,
  type HostFetchOptions,
  type HostFetchResponse,
} from '@quilltap/plugin-sdk';

/**
 * Fetch `url` through the host's `safeFetch` service.
 *
 * Rejects with an `Error` whose `code` is a `HostFetchErrorCode`: the host's
 * refusal or failure, `REFUSED` when `options.allowUrl` refused a hop, or
 * `HOST_SERVICE_MISSING` outside a host that provides the service (a plugin's
 * own test without `createTestHost({ safeFetch })`, or a script).
 *
 * @param url The URL to fetch
 * @param options The body cap (required) and the request's options
 */
export function hostFetch(url: string, options: HostFetchOptions): Promise<HostFetchResponse> {
  const service = readHostServices().safeFetch;
  if (!service) {
    const error = new Error('The Quilltap host provides no safeFetch service here') as Error & { code: string };
    error.code = 'HOST_SERVICE_MISSING';
    return Promise.reject(error);
  }
  return service(url, options);
}
