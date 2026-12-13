/**
 * Host Services for Plugins
 *
 * The one place the host hands its services to plugins: a logger that writes
 * into Quilltap's own log, the application's version, the check for tool
 * names reserved for Quilltap's own tools
 * (`lib/constants/reserved-tool-names.ts`), and the guarded fetch for URLs a
 * plugin did not choose (`safeFetch`, `lib/net/safe-fetch.ts`). The contract —
 * which services exist and how they reach a plugin's own bundled copy of the
 * SDK — is defined once, in the plugin contract (`@quilltap/plugin-sdk`:
 * `QuilltapHostServices`, `provideHostServices`). This module is the host's
 * implementation of it, and the only host code that may call those functions.
 * The keys are a wire format: a plugin's own bundled copy of the SDK's
 * runtime reads them, so a key never changes once published.
 *
 * Adding a service: add it to `QuilltapHostServices` in the SDK's contract,
 * provide it here, and read it in the SDK's runtime. Never write a host global
 * by hand.
 *
 * @module plugins/host-services
 */

import {
  provideHostServices,
  withdrawHostServices,
  type HostFetch,
  type HostFetchErrorCode,
  type QuilltapHostServices,
} from '@quilltap/plugin-sdk';
import packageJson from '@/package.json';
import { logger } from '@/lib/logger';
import { isReservedToolName } from '@/lib/constants/reserved-tool-names';
import { getErrorMessage } from '@/lib/error-utils';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { pluginLoggerFactory } from './plugin-logger-bridge';

/** An `Error` carrying the code a plugin reads to tell a refusal from a failure. */
type HostFetchFailure = Error & { code: HostFetchErrorCode };

function hostFetchFailure(code: HostFetchErrorCode, message: string): HostFetchFailure {
  return Object.assign(new Error(message), { code });
}

/**
 * The `safeFetch` host service: the plugin's options passed to the host's
 * `safeFetch`, never with `allowPrivate`. `Accept-Encoding` is always
 * `identity` (a plugin's own value is replaced), and `safeFetch` decodes a
 * body the server compresses anyway (#555), so a plugin needs no decoder. A refusal or failure rejects with an `Error` whose `code` is the
 * `SafeFetchErrorCode` (`REFUSED` when the plugin's `allowUrl` refused a
 * hop); anything else that throws is a `NETWORK` failure.
 */
export const hostSafeFetch: HostFetch = async (url, options) => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (name.toLowerCase() !== 'accept-encoding') headers[name] = value;
  }
  headers['accept-encoding'] = 'identity';

  logger.debug('Plugin safeFetch request', {
    context: 'plugins.host-services.safe-fetch',
    method: options.method ?? 'GET',
    redirect: options.redirect ?? 'follow',
    overflow: options.overflow ?? 'error',
    maxBytes: options.maxBytes,
    hasAllowUrl: typeof options.allowUrl === 'function',
  });

  try {
    const response = await safeFetch(url, {
      maxBytes: options.maxBytes,
      method: options.method,
      headers,
      body: options.body,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      redirect: options.redirect,
      maxRedirects: options.maxRedirects,
      allowUrl: options.allowUrl,
      overflow: options.overflow,
      schemes: options.schemes,
    });
    logger.debug('Plugin safeFetch answered', {
      context: 'plugins.host-services.safe-fetch',
      status: response.status,
      bytes: response.body.length,
      truncated: response.truncated,
      redirected: response.redirected,
    });
    return {
      url: response.url,
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      headers: response.headers,
      body: response.body,
      truncated: response.truncated,
      redirected: response.redirected,
    };
  } catch (error) {
    const failure =
      error instanceof SafeFetchError
        ? hostFetchFailure(error.code, error.message)
        : hostFetchFailure('NETWORK', getErrorMessage(error));
    logger.debug('Plugin safeFetch failed', {
      context: 'plugins.host-services.safe-fetch',
      code: failure.code,
      message: failure.message,
    });
    throw failure;
  }
};

/**
 * Provide the host's services to plugins.
 *
 * Call before any plugin is loaded: a plugin creates its logger at module
 * load, and one created before the services are in place falls back to the
 * console for the life of the process.
 */
export function provideHostServicesToPlugins(): void {
  const services: QuilltapHostServices = {
    createLogger: pluginLoggerFactory,
    appVersion: packageJson.version,
    isReservedToolName,
    safeFetch: hostSafeFetch,
  };

  provideHostServices(services);

  logger.debug('Host services provided to plugins', {
    context: 'plugins.host-services',
    services: Object.keys(services),
    appVersion: services.appVersion,
  });
}

/**
 * Withdraw the host's services.
 *
 * Called when the plugin system is reset, and by tests.
 */
export function withdrawHostServicesFromPlugins(): void {
  withdrawHostServices();

  logger.debug('Host services withdrawn from plugins', {
    context: 'plugins.host-services',
  });
}
