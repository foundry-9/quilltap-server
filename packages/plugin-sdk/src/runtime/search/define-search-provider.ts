/**
 * The web-search provider skeleton.
 *
 * A search plugin says how to ask its API (`request`), how to read the
 * answer (`parse`) and what to tell the user when the API refuses
 * (`statusMessages`, `errorMessage`). {@link defineSearchProvider} fills in
 * the rest of the contract's `SearchProviderPlugin`: the search itself,
 * bounded by the `search` call budget, with one error envelope; the key check,
 * a one-result search bounded by the `keyCheck` budget; and the result text
 * the model reads, from {@link formatSearchResults}.
 *
 * @module @quilltap/plugin-sdk/runtime/search
 */

import type {
  PluginIconData,
  SearchOutput,
  SearchProviderConfigRequirements,
  SearchProviderMetadata,
  SearchProviderPlugin,
  SearchResult,
} from '@quilltap/plugin-sdk';
import { createPluginLogger } from '../logging/plugin-logger';
import { callSignal } from '../providers/call-budget';
import { getQuilltapUserAgent } from '../version';

/** One HTTP request to a search API. */
export interface SearchRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  /** The request body, already serialised (a POST's JSON). */
  body?: string;
}

/** What a search plugin supplies; {@link defineSearchProvider} does the rest. */
export interface SearchProviderSpec {
  /** The plugin's name, for its log lines (`qtap-plugin-search-brave`). */
  pluginName: string;
  /** The API's name in an error the user reads: `"<apiName> error: 500 …"`. */
  apiName: string;
  metadata: SearchProviderMetadata;
  config: SearchProviderConfigRequirements;
  icon?: PluginIconData;
  /**
   * The request for a query. A key check asks for `('test', 1, apiKey, baseUrl)`.
   *
   * `baseUrl` is the one the host passed to `executeSearch` or
   * `validateApiKey` (the manifest's `searchProviderConfig.baseUrlDefault`,
   * else the plugin's `config.baseUrlDefault`), or undefined when it passed
   * none. A request that ignores it, as one written for SDK 1.0.0 does, works
   * as before. Passed from SDK 1.1.0.
   */
  request(query: string, maxResults: number, apiKey: string, baseUrl?: string): SearchRequest;
  /**
   * The results in a successful answer's JSON. `maxResults` is what the
   * caller asked for; the skeleton does not cut the list itself.
   */
  parse(json: unknown, maxResults: number): SearchResult[];
  /** The message for a refused request, by HTTP status (401, 403, 429, …). */
  statusMessages: Readonly<Record<number, string>>;
  /**
   * A message read from the refusal's body, consulted before
   * `statusMessages` (an API that names its errors with codes in the body).
   * Return undefined to fall through.
   */
  errorMessage?(status: number, bodyText: string): string | undefined;
}

/**
 * The text after "Published:" for a result's date, or null when there is no
 * date to show. A date that parses prints as `toLocaleDateString()`; any other
 * non-empty text prints as given ("2 days ago" is still worth telling the
 * model); empty text prints nothing.
 */
function formatPublishedDate(publishedDate: string | undefined): string | null {
  const text = publishedDate?.trim();
  if (!text) return null;
  const published = new Date(text);
  return Number.isNaN(published.getTime()) ? text : published.toLocaleDateString();
}

/**
 * Search results as the text the model reads: a count, then each result
 * numbered with its date label (see {@link formatPublishedDate}), title, URL
 * and summary.
 */
export function formatSearchResults(results: SearchResult[]): string {
  if (results.length === 0) {
    return 'No search results found.';
  }

  const formatted = results.map((result, index) => {
    const date = formatPublishedDate(result.publishedDate);
    const dateStr = date === null ? '' : ` (Published: ${date})`;

    return `[Result ${index + 1}]${dateStr}
Title: ${result.title}
URL: ${result.url}
Summary: ${result.snippet}`;
  });

  return `Found ${results.length} search results:\n\n${formatted.join('\n\n')}`;
}

/**
 * A caught value's message: an `Error`'s, or any object's string `message`
 * (an abort's `DOMException` from another realm), else undefined.
 */
function messageOf(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return undefined;
}

/** The request as `fetch` takes it, with the User-Agent and the signal added. */
function toFetchInit(request: SearchRequest, signal: AbortSignal): RequestInit {
  const headers: Record<string, string> = { ...request.headers };
  if (!Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent')) {
    headers['User-Agent'] = getQuilltapUserAgent();
  }
  const init: RequestInit = { method: request.method, headers, signal };
  if (request.body !== undefined) init.body = request.body;
  return init;
}

/**
 * A complete search provider plugin from a {@link SearchProviderSpec}.
 *
 * - `executeSearch` sends `request(query, maxResults, apiKey, baseUrl)` with the
 *   `search` call budget. A refusal gives `{ success: false, error,
 *   totalFound: 0, query }` with the first of `errorMessage`, the status's
 *   entry in `statusMessages`, or `"<apiName> error: <status> <statusText> -
 *   <body>"`; a network failure or timeout gives the same envelope with the
 *   error's message. A success gives `parse`'s results.
 * - `validateApiKey` sends a one-result search
 *   (`request('test', 1, apiKey, baseUrl)`) with the `keyCheck` budget and
 *   answers whether it succeeded; it never throws.
 *
 * The base URL is the one the host passes; SDK 1.0.0 passed none to `request`.
 * - `formatResults` is {@link formatSearchResults}.
 */
export function defineSearchProvider(spec: SearchProviderSpec): SearchProviderPlugin {
  const log = () => createPluginLogger(spec.pluginName);

  const failure = (query: string, error: string): SearchOutput => ({
    success: false,
    error,
    totalFound: 0,
    query,
  });

  const plugin: SearchProviderPlugin = {
    metadata: spec.metadata,
    config: spec.config,

    async executeSearch(query: string, maxResults: number, apiKey: string, baseUrl?: string): Promise<SearchOutput> {
      log().debug('Web search requested', {
        provider: spec.metadata.providerName,
        queryLength: query.length,
        maxResults,
        hasBaseUrl: baseUrl !== undefined,
      });
      try {
        const request = spec.request(query, maxResults, apiKey, baseUrl);
        const response = await fetch(request.url, toFetchInit(request, callSignal('search')));

        if (!response.ok) {
          const errorText = await response.text();
          const message =
            spec.errorMessage?.(response.status, errorText) ??
            spec.statusMessages[response.status] ??
            `${spec.apiName} error: ${response.status} ${response.statusText} - ${errorText}`;
          log().debug('Web search refused', { provider: spec.metadata.providerName, status: response.status });
          return failure(query, message);
        }

        const results = spec.parse(await response.json(), maxResults);
        log().debug('Web search answered', { provider: spec.metadata.providerName, results: results.length });
        return { success: true, results, totalFound: results.length, query };
      } catch (error) {
        const message = messageOf(error) ?? `Unknown error during ${spec.apiName} search`;
        log().debug('Web search failed', { provider: spec.metadata.providerName, error: message });
        return failure(query, message);
      }
    },

    formatResults: formatSearchResults,

    async validateApiKey(apiKey: string, baseUrl?: string): Promise<boolean> {
      try {
        const request = spec.request('test', 1, apiKey, baseUrl);
        const response = await fetch(request.url, toFetchInit(request, callSignal('keyCheck')));
        log().debug('Search API key checked', { provider: spec.metadata.providerName, status: response.status });
        return response.ok;
      } catch (error) {
        log().debug('Search API key check failed', {
          provider: spec.metadata.providerName,
          error: messageOf(error) ?? String(error),
        });
        return false;
      }
    },
  };

  if (spec.icon !== undefined) plugin.icon = spec.icon;
  return plugin;
}
