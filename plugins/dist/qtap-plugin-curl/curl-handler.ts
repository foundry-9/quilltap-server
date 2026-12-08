/**
 * curl HTTP Request Handler
 *
 * Sends the request through the host's guarded fetch (`hostFetch`), which
 * connects only to public addresses it has checked, checks every redirect
 * hop again and caps the body. The allowlist is asked about every hop too,
 * as the fetch's `allowUrl`.
 */

import { convert as htmlToText } from 'html-to-text';
import type { HostFetchErrorCode } from '@quilltap/plugin-sdk';
import { createPluginLogger, getQuilltapUserAgent, hostFetch } from '@quilltap/plugin-sdk/runtime';
import type { CurlToolInput, CurlToolConfig, CurlToolOutput } from './types';
import { allowlistRefusal, parseUrlPatterns } from './url-validator';

const log = createPluginLogger('qtap-plugin-curl');

/**
 * Default configuration values
 */
const DEFAULTS: CurlToolConfig = {
  allowedUrlPatterns: '',
  maxResponseSize: 102400,   // 100KB
  defaultTimeout: 30,
  followRedirects: true,
};

/**
 * Maximum allowed timeout (enforced regardless of config)
 */
const MAX_TIMEOUT = 60;

/**
 * Redirect hops followed per request; the host checks every hop.
 */
const MAX_REDIRECT_HOPS = 5;

/**
 * Hard ceiling on bytes read from a response, independent of configuration.
 * The host stops reading here and reports the body truncated.
 */
const MAX_READ_BYTES = 10 * 1024 * 1024;

/**
 * Parse header strings into a Headers object
 *
 * @param headerInput Single header string or array of headers
 * @returns Headers object
 */
function parseHeaders(headerInput: string | string[] | undefined): Headers {
  const headers = new Headers();

  if (!headerInput) {
    return headers;
  }

  const headerList = Array.isArray(headerInput) ? headerInput : [headerInput];

  for (const header of headerList) {
    const colonIndex = header.indexOf(':');
    if (colonIndex > 0) {
      const name = header.substring(0, colonIndex).trim();
      const value = header.substring(colonIndex + 1).trim();
      headers.append(name, value);
    }
  }

  return headers;
}

/**
 * Convert fetch Headers to a plain object
 */
function headersToObject(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

/**
 * Truncate body text to max size
 *
 * @param body The body text
 * @param maxSize Maximum size in bytes
 * @returns Truncated body and metadata
 */
function truncateBody(
  body: string,
  maxSize: number
): { body: string; truncated: boolean; originalSize: number } {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(body);
  const originalSize = bytes.length;

  if (originalSize <= maxSize) {
    return { body, truncated: false, originalSize };
  }

  // Truncate to maxSize bytes and decode
  const truncatedBytes = bytes.slice(0, maxSize);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const truncatedBody = decoder.decode(truncatedBytes);

  return {
    body: truncatedBody + '\n\n[Response truncated - original size: ' + originalSize + ' bytes]',
    truncated: true,
    originalSize,
  };
}

/** The code a failed `hostFetch` rejected with, if it carries one. */
function failureCode(error: unknown): HostFetchErrorCode | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? (code as HostFetchErrorCode) : undefined;
}

/** An error message, or a fallback for a thrown non-error. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error occurred';
}

/**
 * Why the first request was refused before it was sent, in the words curl
 * has always used for a URL it was given.
 */
function firstUrlRefusal(code: 'BAD_URL' | 'BAD_SCHEME', url: string, hostMessage: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Invalid URL format.';
  }
  if (code === 'BAD_SCHEME') {
    return `Invalid protocol: ${parsed.protocol}. Only http and https are allowed.`;
  }
  if (parsed.username || parsed.password) {
    return 'URLs with embedded credentials are not allowed.';
  }
  return hostMessage;
}

/**
 * Turn a `hostFetch` rejection into curl's error text.
 *
 * `checkedUrls` are the URLs the allowlist was asked about, in order: the
 * host asks it about each hop after the URL parses and before the address is
 * resolved. A refusal of any hop after the first is a redirect, and says so.
 */
function describeFailure(
  error: unknown,
  inputUrl: string,
  checkedUrls: readonly string[],
  timeoutMs: number,
): string {
  const code = failureCode(error);
  const message = messageOf(error);

  // The hop that failed: checks made before the allowlist (URL, scheme) fail
  // on a hop it has not seen yet; the rest on the last one it saw.
  const beforeAllowlist = code === 'BAD_URL' || code === 'BAD_SCHEME';
  const hop = beforeAllowlist ? checkedUrls.length : checkedUrls.length - 1;
  const onRedirect = hop > 0;
  const hopUrl = checkedUrls[hop] ?? inputUrl;
  const redirectNote = (text: string) => (onRedirect ? `Redirect blocked: ${text}` : text);

  switch (code) {
    case 'REFUSED':
      return redirectNote(message);
    case 'BAD_URL':
    case 'BAD_SCHEME':
      return onRedirect ? redirectNote(message) : firstUrlRefusal(code, inputUrl, message);
    case 'BLOCKED_ADDRESS': {
      let host = hopUrl;
      try {
        host = new URL(hopUrl).hostname;
      } catch {
        // keep the URL as written
      }
      return redirectNote(`Access to private/local addresses is blocked: ${host}`);
    }
    case 'DNS_FAILED':
      return redirectNote('DNS lookup failed: Could not resolve hostname');
    case 'TOO_MANY_REDIRECTS':
      return `Too many redirects (limit ${MAX_REDIRECT_HOPS})`;
    case 'TIMEOUT':
      return `Request timed out after ${timeoutMs / 1000} seconds`;
    default:
      break;
  }

  if (message.includes('certificate') || message.includes('SSL')) {
    return `SSL/TLS error: ${message}. Use --insecure to skip certificate verification (not recommended).`;
  }
  if (message.includes('ENOTFOUND') || message.includes('getaddrinfo')) {
    return 'DNS lookup failed: Could not resolve hostname';
  }
  if (message.includes('ECONNREFUSED')) {
    return 'Connection refused: Server is not accepting connections';
  }
  return message;
}

/**
 * Execute a curl request
 *
 * @param input The curl tool input parameters
 * @param config User configuration for the tool
 * @returns The curl output with response data
 */
export async function executeCurlRequest(
  input: CurlToolInput,
  config: Partial<CurlToolConfig>,
  browserUserAgent?: string,
): Promise<CurlToolOutput> {
  const startTime = Date.now();

  // Merge config with defaults
  const effectiveConfig: CurlToolConfig = {
    ...DEFAULTS,
    ...config,
  };

  // Parse allowed patterns; the host asks them about every hop
  const allowedPatterns = parseUrlPatterns(effectiveConfig.allowedUrlPatterns);
  const checkedUrls: string[] = [];
  const allowUrl = (url: string): string | null => {
    checkedUrls.push(url);
    return allowlistRefusal(url, allowedPatterns);
  };

  // Build request options
  const method = input.request || 'GET';
  const headers = parseHeaders(input.header);

  // Set User-Agent if not already set
  // Priority: LLM-specified userAgent > browser User-Agent > Quilltap identifier
  if (!headers.has('User-Agent')) {
    headers.set('User-Agent', input.userAgent || browserUserAgent || getQuilltapUserAgent());
  }

  // Calculate timeout
  const timeout = Math.min(
    input.maxTime || effectiveConfig.defaultTimeout,
    MAX_TIMEOUT
  ) * 1000;

  // Determine redirect behavior
  const followRedirects = input.location !== undefined
    ? input.location
    : effectiveConfig.followRedirects;

  // Add body for methods that support it
  let body: string | undefined;
  if (input.data && ['POST', 'PUT', 'PATCH'].includes(method)) {
    body = input.data;

    // Set Content-Type if not already set and data looks like JSON
    if (!headers.has('Content-Type')) {
      try {
        JSON.parse(input.data);
        headers.set('Content-Type', 'application/json');
      } catch {
        // Not JSON, don't set Content-Type
      }
    }
  }

  log.debug('curl request', {
    method,
    patterns: allowedPatterns.length,
    followRedirects,
    timeoutMs: timeout,
  });

  try {
    const response = await hostFetch(input.url, {
      method,
      headers: headersToObject(headers),
      body,
      timeoutMs: timeout,
      maxBytes: MAX_READ_BYTES,
      overflow: 'truncate',
      redirect: followRedirects ? 'follow' : 'manual',
      maxRedirects: MAX_REDIRECT_HOPS,
      allowUrl,
    });

    let bodyText = new TextDecoder('utf-8', { fatal: false }).decode(response.body);

    // Convert HTML to text if render option is enabled
    if (input.render) {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        bodyText = htmlToText(bodyText, {
          wordwrap: 120,
          selectors: [
            { selector: 'a', options: { ignoreHref: true } },
            { selector: 'img', format: 'skip' },
            { selector: 'script', format: 'skip' },
            { selector: 'style', format: 'skip' },
          ],
        });
      }
    }

    const truncation = truncateBody(
      bodyText,
      effectiveConfig.maxResponseSize
    );
    const { body: outputBody, originalSize } = truncation;
    const truncated = truncation.truncated || response.truncated;

    // Build output
    const output: CurlToolOutput = {
      success: true,
      statusCode: response.status,
      statusText: response.statusText,
      headers: headersToObject(response.headers),
      body: outputBody,
      bodyTruncated: truncated,
      timing: { totalMs: Date.now() - startTime },
    };

    if (truncated) {
      output.originalSize = originalSize;
    }

    // Track redirects
    if (response.redirected) {
      output.finalUrl = response.url;
    }

    log.debug('curl response', {
      status: response.status,
      hops: checkedUrls.length,
      truncated,
    });

    return output;
  } catch (error) {
    const totalMs = Date.now() - startTime;
    const text = describeFailure(error, input.url, checkedUrls, timeout);
    log.debug('curl request failed', { code: failureCode(error), hops: checkedUrls.length, error: text });
    return {
      success: false,
      error: text,
      timing: { totalMs },
    };
  }
}
