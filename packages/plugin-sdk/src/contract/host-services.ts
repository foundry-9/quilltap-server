/**
 * Host services: what the Quilltap host provides to every plugin it loads.
 *
 * This module is the one definition of that contract — the shape of each
 * service, the name it travels under, and the two functions that write and
 * read it. The host calls {@link provideHostServices}; plugin code (through
 * the SDK's runtime) calls {@link readHostServices}. Nothing else should touch
 * the names below.
 *
 * **Why globals.** A plugin may be bundled with its own copy of this package,
 * so the host and a plugin need not share a module instance: a value the host
 * stores in a module variable is invisible to the plugin's copy of that
 * module. `globalThis` is the only object both sides have in common, so that
 * is where the services are handed over.
 *
 * **The names are a wire format.** Every plugin already built reads these
 * exact keys through the copy of the runtime it was bundled with or lent, and
 * an older host writes them. Renaming one, or folding them into a single object,
 * would silently cut those plugins off from the host's log and version. Add a
 * service by adding a field and a key; never change an existing one.
 *
 * **Every service is optional to the reader.** A plugin may be running outside
 * Quilltap (a test, a script) or under a host older than the service it wants,
 * so {@link readHostServices} returns only what is actually there and a plugin
 * must have a fallback for each.
 *
 * @module @quilltap/plugin-sdk/contract/host-services
 */

import type { LogContext, PluginLogger } from './logger';

/**
 * A plugin logger that can derive child loggers carrying extra context.
 */
export interface PluginLoggerWithChild extends PluginLogger {
  /**
   * Create a child logger with additional context
   * @param additionalContext Context to merge with the parent's context
   * @returns A new logger with the combined context
   */
  child(additionalContext: LogContext): PluginLoggerWithChild;
}

/**
 * Creates the logger a named plugin writes through.
 *
 * @param pluginName The plugin's identifier (e.g. `qtap-plugin-openai`)
 */
export type PluginLoggerFactory = (pluginName: string) => PluginLoggerWithChild;

/**
 * Answers whether a tool name is reserved for one of the host's own tools.
 *
 * @param name A tool name a plugin is about to offer
 */
export type ReservedToolNameCheck = (name: string) => boolean;

/**
 * Why a {@link HostFetch} call failed: the `code` on the `Error` it rejects
 * with. Every code but the last two is the host's own refusal or failure
 * (`lib/net/safe-fetch.ts`); `REFUSED` is the plugin's `allowUrl` answering
 * with a message; `HOST_SERVICE_MISSING` is `/runtime`'s `hostFetch` running
 * outside a host that provides the service.
 */
export type HostFetchErrorCode =
  | 'BAD_URL'
  | 'BAD_SCHEME'
  | 'BLOCKED_ADDRESS'
  | 'DNS_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'BAD_ENCODING'
  | 'REFUSED'
  | 'HOST_SERVICE_MISSING';

/** Options for one {@link HostFetch} call. */
export interface HostFetchOptions {
  /** Hard cap on response body bytes (required). */
  maxBytes: number;
  /** HTTP method (default `GET`). */
  method?: string;
  /**
   * Request headers. The host always sends `Accept-Encoding: identity`, and
   * decodes a body the server compresses anyway (gzip, deflate, br), so the
   * body needs no decoding; `maxBytes` caps the decoded bytes. Any other
   * encoding rejects with `BAD_ENCODING`.
   */
  headers?: Record<string, string>;
  /** Request body. */
  body?: string | Uint8Array;
  /** Total time for the exchange, redirects and body included (default 30 s). */
  timeoutMs?: number;
  /** Aborts the exchange; reported as `TIMEOUT`. */
  signal?: AbortSignal;
  /** `follow` (the default) follows redirects, checking each hop; `manual` returns a 3xx as it is. */
  redirect?: 'follow' | 'manual';
  /** Redirect hops followed before `TOO_MANY_REDIRECTS` (default 5). */
  maxRedirects?: number;
  /**
   * Asked before every request, the first and each redirect hop, with that
   * hop's URL. A string refuses the hop: the call rejects with code `REFUSED`
   * and that string as its message. `null` lets it through to the host's own
   * address checks.
   */
  allowUrl?: (url: string) => string | null;
  /** At `maxBytes`: `error` (the default) rejects with `TOO_LARGE`; `truncate` keeps what was read. */
  overflow?: 'error' | 'truncate';
  /** The schemes allowed (default both). */
  schemes?: Array<'http:' | 'https:'>;
}

/** What a {@link HostFetch} call answers. A non-2xx status is an answer, not a rejection. */
export interface HostFetchResponse {
  /** The URL that answered, after any redirects. */
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  headers: Headers;
  body: Uint8Array;
  /** The body stopped at `maxBytes` (only with `overflow: 'truncate'`). */
  truncated: boolean;
  /** At least one redirect was followed. */
  redirected: boolean;
}

/**
 * Fetch a URL the plugin did not choose (one a model or a user gave it)
 * through the host's guarded fetch: public addresses only, the connection
 * pinned to the addresses checked, every redirect hop checked again, the body
 * capped. Rejects with an `Error` carrying a {@link HostFetchErrorCode} `code`.
 */
export type HostFetch = (url: string, options: HostFetchOptions) => Promise<HostFetchResponse>;

/**
 * The services the Quilltap host provides to the plugins it loads.
 */
export interface QuilltapHostServices {
  /**
   * Creates a logger that writes into the host's own log, tagged with the
   * plugin's name.
   */
  createLogger: PluginLoggerFactory;

  /**
   * The host application's version (e.g. `4.15.0`), so a plugin can identify
   * the application in the requests it makes.
   */
  appVersion: string;

  /**
   * Whether a tool name is reserved for one of the host's own tools. The host
   * refuses a plugin tool by such a name; a plugin whose tools are named at
   * run time (MCP) asks first and renames.
   */
  isReservedToolName: ReservedToolNameCheck;

  /**
   * The host's guarded fetch, for URLs a plugin did not choose. Provider API
   * calls do not use it.
   */
  safeFetch: HostFetch;
}

/**
 * The `globalThis` key each service travels under. A wire format — see the
 * module notes before changing anything here.
 */
const HOST_SERVICE_GLOBALS: { readonly [Name in keyof QuilltapHostServices]: string } = {
  createLogger: '__quilltap_logger_factory',
  appVersion: '__quilltap_app_version',
  isReservedToolName: '__quilltap_is_reserved_tool_name',
  safeFetch: '__quilltap_safe_fetch',
};

const SERVICE_NAMES = Object.keys(HOST_SERVICE_GLOBALS) as Array<keyof QuilltapHostServices>;

function hostGlobals(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>;
}

/**
 * Provide host services to plugins.
 *
 * Called by the Quilltap host before it loads any plugin. Only the services
 * named in the argument are touched, so they can be provided one at a time; a
 * service passed as `undefined` is withdrawn.
 *
 * **Host API — not for plugin use.**
 *
 * @param services The services to provide
 */
export function provideHostServices(services: Partial<QuilltapHostServices>): void {
  const globals = hostGlobals();
  for (const name of SERVICE_NAMES) {
    if (name in services) {
      globals[HOST_SERVICE_GLOBALS[name]] = services[name];
    }
  }
}

/**
 * Withdraw every host service.
 *
 * Called by the host when it unloads the plugin system, and by tests.
 *
 * **Host API — not for plugin use.**
 */
export function withdrawHostServices(): void {
  const globals = hostGlobals();
  for (const name of SERVICE_NAMES) {
    globals[HOST_SERVICE_GLOBALS[name]] = undefined;
  }
}

/**
 * Read the services the host has provided.
 *
 * Returns only the services that are present and well-formed. Outside
 * Quilltap the result is empty, and under an older host a newer service is
 * simply missing — check each one before using it.
 *
 * @returns The services currently available
 */
export function readHostServices(): Partial<QuilltapHostServices> {
  const globals = hostGlobals();
  const services: Partial<QuilltapHostServices> = {};

  const createLogger = globals[HOST_SERVICE_GLOBALS.createLogger];
  if (typeof createLogger === 'function') {
    services.createLogger = createLogger as PluginLoggerFactory;
  }

  const appVersion = globals[HOST_SERVICE_GLOBALS.appVersion];
  if (typeof appVersion === 'string') {
    services.appVersion = appVersion;
  }

  const isReservedToolName = globals[HOST_SERVICE_GLOBALS.isReservedToolName];
  if (typeof isReservedToolName === 'function') {
    services.isReservedToolName = isReservedToolName as ReservedToolNameCheck;
  }

  const safeFetch = globals[HOST_SERVICE_GLOBALS.safeFetch];
  if (typeof safeFetch === 'function') {
    services.safeFetch = safeFetch as HostFetch;
  }

  return services;
}
