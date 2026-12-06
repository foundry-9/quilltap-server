/**
 * One HTTP exchange, connected only to addresses that were already checked.
 *
 * `validateUrlResolved` resolves a host and checks every address it gets. A
 * plain `fetch` would resolve the name again when it connects, and could get a
 * different answer. This sends the request with Node's own `http` / `https`
 * and a `lookup` that answers from the checked addresses, so the connection
 * goes where the check looked. TLS still verifies the certificate against the
 * URL's host name. Redirects are not followed here; the handler follows them
 * itself, validating each hop.
 */

import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { LookupAddress } from 'node:dns';

/** What the handler reads from a response. A `Response` satisfies it too. */
export interface PinnedResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}

export interface PinnedRequestInit {
  method: string;
  headers: Headers;
  body?: string;
  signal?: AbortSignal;
}

function hostOf(url: URL): string {
  const h = url.hostname;
  return h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
}

function toHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  return headers;
}

/** Undo a content encoding, as `fetch` does. */
function decoded(res: http.IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return res.pipe(zlib.createGunzip());
    case 'deflate':
      return res.pipe(zlib.createInflate());
    case 'br':
      return res.pipe(zlib.createBrotliDecompress());
    default:
      return res;
  }
}

/**
 * Send one request to `url`, connecting only to `addresses`. Rejects with the
 * underlying error (an `AbortError` when `signal` fires).
 */
export function pinnedFetch(
  url: string,
  init: PinnedRequestInit,
  addresses: readonly LookupAddress[],
): Promise<PinnedResponse> {
  return new Promise((resolve, reject) => {
    if (addresses.length === 0) {
      reject(new Error('No validated address to connect to'));
      return;
    }
    const target = new URL(url);
    const lib = target.protocol === 'https:' ? https : http;

    const lookup = (
      _hostname: string,
      opts: { all?: boolean } | undefined,
      cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
    ): void => {
      if (opts && opts.all) cb(null, [...addresses]);
      else cb(null, addresses[0].address, addresses[0].family);
    };

    const headers: Record<string, string> = {};
    init.headers.forEach((value, name) => {
      headers[name] = value;
    });
    if (!('accept-encoding' in headers)) headers['accept-encoding'] = 'gzip, deflate, br';
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body));

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: hostOf(target),
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: init.method,
        headers,
        agent: false,
        lookup: lookup as never,
        signal: init.signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const nullBody = init.method === 'HEAD' || status === 204 || status === 205 || status === 304;
        let body: ReadableStream<Uint8Array> | null = null;
        if (nullBody) {
          res.resume();
        } else {
          const stream = decoded(res);
          stream.on('error', () => {
            // Surfaces to the reader through the web stream.
          });
          body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
        }
        resolve({
          status,
          statusText: res.statusMessage ?? '',
          headers: toHeaders(res.headers),
          body,
        });
      },
    );
    req.on('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
