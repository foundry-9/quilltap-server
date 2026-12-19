/**
 * Outbound HTTP for URLs that came from outside the server's own configuration.
 *
 * Rules enforced here, in one place:
 * - http and https only, no embedded credentials.
 * - The hostname is resolved once; every resolved address must be a public
 *   unicast address (unless `allowPrivate`), and the connection is pinned to
 *   the addresses that were checked.
 * - Redirects are followed manually, up to a fixed number of hops, and each
 *   hop is validated the same way (or, with `redirect: 'manual'`, a 3xx is
 *   returned unfollowed). A caller's `allowUrl` is asked about every hop too.
 * - The body is read as a stream and the request aborted at `maxBytes`,
 *   whether or not Content-Length is present or honest (or, with
 *   `overflow: 'truncate'`, the bytes read so far are returned).
 * - `Accept-Encoding: identity` is asked for unless the caller sets its own.
 *   A body the server compresses anyway (`Content-Encoding` gzip, x-gzip,
 *   deflate or br, in any sequence) is decompressed as it streams, and
 *   `maxBytes` caps the decompressed bytes, so a small compressed body that
 *   inflates past the cap stops there. Any other encoding is refused with
 *   `BAD_ENCODING`, as is a body that does not decode. The response headers
 *   are returned as the server sent them (#555).
 * - A total timeout covers the whole exchange, redirects included.
 *
 * Plugins reach this through the `safeFetch` host service
 * (`lib/plugins/host-services.ts`, `hostFetch` in the SDK's `/runtime`),
 * never with an address check of their own.
 *
 * Provider API calls (including local model servers) do not go through here.
 */

import http from 'node:http';
import https from 'node:https';
import { promises as dnsPromises } from 'node:dns';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import type { Transform } from 'node:stream';
import type { LookupAddress } from 'node:dns';
import { logger } from '@/lib/logger';
import { isLocalHostname, isNonPublicAddress, normalizeHost } from '@/lib/net/ip-classifier';

const log = logger.child({ module: 'safe-fetch' });

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;

export type SafeFetchErrorCode =
  | 'BAD_URL'
  | 'BAD_SCHEME'
  | 'BLOCKED_ADDRESS'
  | 'DNS_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'NETWORK'
  /** The body's `Content-Encoding` is not one we decode, or the body did not decode. */
  | 'BAD_ENCODING'
  /** The caller's `allowUrl` refused a hop; the message is its answer. */
  | 'REFUSED';

export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

export interface SafeFetchOptions {
  /** Hard cap on response body bytes (required). */
  maxBytes: number;
  /** Permit private, loopback and link-local destinations. Default false. */
  allowPrivate?: boolean;
  /** Total time allowed for the exchange, redirects included. */
  timeoutMs?: number;
  /** Redirect hops allowed. Default 5. */
  maxRedirects?: number;
  method?: string;
  headers?: Record<string, string> | Headers;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** `follow` (default) follows redirects, checking each hop; `manual` returns a 3xx as it is. */
  redirect?: 'follow' | 'manual';
  /**
   * Asked before every request, the first and each redirect hop, with that
   * hop's URL (after the scheme and credential checks, before DNS). A string
   * refuses the hop with code `REFUSED` and that message.
   */
  allowUrl?: (url: string) => string | null;
  /** At `maxBytes`: `error` (default) throws `TOO_LARGE`; `truncate` returns what was read. */
  overflow?: 'error' | 'truncate';
  /** The schemes allowed (default http and https). */
  schemes?: ReadonlyArray<'http:' | 'https:'>;
}

export interface SafeFetchResponse {
  /** Final URL after redirects. */
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  headers: Headers;
  body: Buffer;
  /** The body stopped at `maxBytes` (only with `overflow: 'truncate'`). */
  truncated: boolean;
  redirected: boolean;
  text(): string;
  json<T = unknown>(): T;
}

interface ResolvedTarget {
  url: URL;
  addresses: LookupAddress[];
}

interface TargetRules {
  allowPrivate: boolean;
  schemes: ReadonlyArray<'http:' | 'https:'>;
  allowUrl?: (url: string) => string | null;
}

/** Validate a URL and resolve its host to checked addresses. */
async function resolveTarget(rawUrl: string, rules: TargetRules): Promise<ResolvedTarget> {
  const { allowPrivate } = rules;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('BAD_URL', 'Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError('BAD_SCHEME', `Unsupported URL scheme: ${url.protocol}`);
  }
  if (!rules.schemes.includes(url.protocol)) {
    throw new SafeFetchError('BAD_SCHEME', `URL scheme not allowed here: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new SafeFetchError('BAD_URL', 'URLs with embedded credentials are not allowed');
  }
  if (rules.allowUrl) {
    const refusal = rules.allowUrl(url.toString());
    if (refusal !== null) {
      log.debug('Caller refused destination', { host: url.host });
      throw new SafeFetchError('REFUSED', refusal);
    }
  }

  const host = normalizeHost(url.hostname);
  if (!host) throw new SafeFetchError('BAD_URL', 'URL has no host');

  let addresses: LookupAddress[];
  const literalFamily = isIP(host);
  if (literalFamily) {
    addresses = [{ address: host, family: literalFamily }];
  } else {
    if (!allowPrivate && isLocalHostname(host)) {
      throw new SafeFetchError('BLOCKED_ADDRESS', `Host is not a public address: ${host}`);
    }
    try {
      addresses = await dnsPromises.lookup(host, { all: true, verbatim: true });
    } catch (err) {
      throw new SafeFetchError('DNS_FAILED', `Could not resolve host ${host}: ${(err as Error).message}`);
    }
    if (!addresses.length) throw new SafeFetchError('DNS_FAILED', `No addresses for host ${host}`);
  }

  if (!allowPrivate) {
    for (const a of addresses) {
      if (isNonPublicAddress(a.address)) {
        log.debug('Refused non-public destination', { host, address: a.address });
        throw new SafeFetchError('BLOCKED_ADDRESS', `Host resolves to a non-public address: ${host}`);
      }
    }
  }
  return { url, addresses };
}

function headersToRecord(h: Record<string, string> | Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  if (h instanceof Headers) {
    h.forEach((v, k) => { out[k.toLowerCase()] = v; });
  } else {
    for (const [k, v] of Object.entries(h as Record<string, string>)) out[k.toLowerCase()] = v;
  }
  return out;
}

interface RawResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer;
  truncated: boolean;
}

function toHeaders(raw: http.IncomingHttpHeaders): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) v.forEach((x) => h.append(k, x));
    else if (v !== undefined) h.set(k, v);
  }
  return h;
}

/** A `Content-Encoding` this module decodes. */
type ContentDecoding = 'gzip' | 'deflate' | 'br';

/**
 * The decoders a `Content-Encoding` header calls for, in the order to run
 * them (the reverse of the order the encodings were applied), or the first
 * coding that cannot be decoded. `identity` and empty entries are skipped;
 * `x-gzip` is gzip (RFC 9110 §8.4.1.3).
 */
function contentDecodings(
  header: string | string[] | undefined,
): { decodings: ContentDecoding[] } | { unsupported: string } {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  const applied: ContentDecoding[] = [];
  for (const entry of value.split(',')) {
    const coding = entry.trim().toLowerCase();
    if (!coding || coding === 'identity') continue;
    if (coding === 'gzip' || coding === 'x-gzip') applied.push('gzip');
    else if (coding === 'deflate') applied.push('deflate');
    else if (coding === 'br') applied.push('br');
    else return { unsupported: coding };
  }
  return { decodings: applied.reverse() };
}

function createDecoder(coding: ContentDecoding): Transform {
  switch (coding) {
    case 'gzip':
      return zlib.createGunzip();
    case 'deflate':
      // HTTP's deflate is the zlib format (RFC 9110 §8.4.1.2).
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
  }
}

function requestOnce(
  target: ResolvedTarget,
  method: string,
  headers: Record<string, string>,
  body: string | Uint8Array | undefined,
  maxBytes: number,
  overflow: 'error' | 'truncate',
  signal: AbortSignal,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const { url, addresses } = target;
    const lib = url.protocol === 'https:' ? https : http;

    // Pin the connection to the addresses that were validated. The answer is
    // deferred, as a real DNS lookup's always is: answered inside
    // `lib.request()`, a connection the system refuses at once fails before
    // Node has wired the socket's errors to the request, and the error
    // surfaces as an uncaught exception instead of rejecting this promise.
    const lookup = (
      _hostname: string,
      opts: { all?: boolean } | undefined,
      cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
    ): void => {
      setImmediate(() => {
        if (opts && opts.all) cb(null, addresses);
        else cb(null, addresses[0].address, addresses[0].family);
      });
    };

    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: normalizeHost(url.hostname),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: false,
        lookup: lookup as never,
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const finish = (truncated: boolean) => {
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? '',
            headers: toHeaders(res.headers),
            body: Buffer.concat(chunks),
            truncated,
          });
        };

        const encodingHeader = res.headers['content-encoding'];
        const coding = contentDecodings(encodingHeader);
        if ('unsupported' in coding) {
          log.debug('safeFetch refused an encoded body', { host: url.host, contentEncoding: encodingHeader });
          res.destroy();
          reject(new SafeFetchError('BAD_ENCODING', `Unsupported Content-Encoding: ${coding.unsupported}`));
          return;
        }
        const decoders = coding.decodings.map(createDecoder);
        const stop = () => {
          res.destroy();
          req.destroy();
          for (const d of decoders) d.destroy();
        };

        // A declared length is the encoded size; it bounds the decoded size
        // only when there is no encoding.
        const declared = Number(res.headers['content-length']);
        if (decoders.length === 0 && overflow === 'error' && Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          reject(new SafeFetchError('TOO_LARGE', `Response exceeds ${maxBytes} bytes`));
          return;
        }

        // The cap is counted on the bytes the caller gets: decoded, when the
        // body was encoded.
        const take = (chunk: Buffer) => {
          if (settled) return;
          total += chunk.length;
          if (total > maxBytes) {
            settled = true;
            if (overflow === 'truncate') {
              chunks.push(chunk.subarray(0, chunk.length - (total - maxBytes)));
              finish(true);
              stop();
              return;
            }
            stop();
            reject(
              new SafeFetchError(
                'TOO_LARGE',
                decoders.length ? `Decoded response exceeds ${maxBytes} bytes` : `Response exceeds ${maxBytes} bytes`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        };
        const end = () => {
          if (settled) return;
          settled = true;
          finish(false);
        };

        if (decoders.length === 0) {
          res.on('data', take);
          res.on('end', end);
        } else {
          log.debug('safeFetch decoding a compressed body', { host: url.host, contentEncoding: encodingHeader });
          let wireBytes = 0;
          res.on('data', (chunk: Buffer) => {
            wireBytes += chunk.length;
          });
          let stream: NodeJS.ReadableStream = res;
          for (const d of decoders) {
            stream = stream.pipe(d);
            d.on('error', (e: Error) => {
              if (settled) return;
              // An encoded header over an empty body (a HEAD, a 204) has
              // nothing to decode.
              if (wireBytes === 0) {
                end();
                stop();
                return;
              }
              settled = true;
              stop();
              reject(new SafeFetchError('BAD_ENCODING', `Could not decode the ${String(encodingHeader)} response body: ${e.message}`));
            });
          }
          const decoded = decoders[decoders.length - 1];
          decoded.on('data', take);
          decoded.on('end', end);
        }
        res.on('error', (e) => {
          if (settled) return;
          settled = true;
          reject(e);
        });
      },
    );
    req.on('error', (e) => reject(e));
    if (body !== undefined) req.write(typeof body === 'string' ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength));
    req.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch a URL with destination, redirect and size checks. Throws
 * `SafeFetchError` for refused or failed requests; a non-2xx status is
 * returned, not thrown.
 */
export async function safeFetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  const {
    maxBytes,
    allowPrivate = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRedirects = MAX_REDIRECTS,
    redirect = 'follow',
    overflow = 'error',
  } = options;
  const rules: TargetRules = {
    allowPrivate,
    schemes: options.schemes ?? ['http:', 'https:'],
    allowUrl: options.allowUrl,
  };
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new SafeFetchError('BAD_URL', 'maxBytes must be a positive number');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (options.signal?.aborted) controller.abort();

  let method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  let headers = headersToRecord(options.headers);
  if (!headers['accept-encoding']) headers['accept-encoding'] = 'identity';
  if (body !== undefined && !headers['content-length']) {
    headers['content-length'] = String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength);
  }

  let currentUrl = url;
  let redirected = false;

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const target = await resolveTarget(currentUrl, rules);
      log.debug('safeFetch request', { host: target.url.host, hop, method, redirect, overflow });

      let raw: RawResponse;
      try {
        raw = await requestOnce(target, method, headers, body, maxBytes, overflow, controller.signal);
      } catch (err) {
        if (err instanceof SafeFetchError) throw err;
        if (controller.signal.aborted) throw new SafeFetchError('TIMEOUT', `Request timed out or was aborted (${target.url.host})`);
        throw new SafeFetchError('NETWORK', `Request failed: ${(err as Error).message}`);
      }

      const location = raw.headers.get('location');
      if (redirect === 'follow' && REDIRECT_STATUSES.has(raw.status) && location) {
        if (hop === maxRedirects) throw new SafeFetchError('TOO_MANY_REDIRECTS', 'Too many redirects');
        const next = new URL(location, target.url);
        if (next.origin !== target.url.origin) {
          delete headers['authorization'];
          delete headers['cookie'];
        }
        if (raw.status === 303 || ((raw.status === 301 || raw.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          delete headers['content-type'];
          delete headers['content-length'];
        }
        currentUrl = next.toString();
        redirected = true;
        log.debug('safeFetch following redirect', { hop: hop + 1, to: next.host });
        continue;
      }

      const bodyBuf = raw.body;
      return {
        url: target.url.toString(),
        status: raw.status,
        statusText: raw.statusText,
        ok: raw.status >= 200 && raw.status < 300,
        headers: raw.headers,
        body: bodyBuf,
        truncated: raw.truncated,
        redirected,
        text: () => bodyBuf.toString('utf8'),
        json: <T = unknown>() => JSON.parse(bodyBuf.toString('utf8')) as T,
      };
    }
    throw new SafeFetchError('TOO_MANY_REDIRECTS', 'Too many redirects');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
