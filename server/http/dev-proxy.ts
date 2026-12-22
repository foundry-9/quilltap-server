/**
 * The Angular dev server behind the Node server (`QUILLTAP_UI=angular` in
 * development; 5.0 port, spec 2 §5.2).
 *
 * `ng serve` listens on `QUILLTAP_NG_DEV_URL` (default
 * `http://127.0.0.1:4200`) and the browser never talks to it: every request
 * that is not under `/api/`, and the dev server's reload socket, is sent on
 * from here. The browser's address is always the Node server's, so the origin
 * gate sees one origin and the Angular side needs no proxy configuration.
 *
 * - **Pages and modules** go through `handleRequest` (`server/app.ts`) like
 *   any page: the origin gate first, then this handler, then compression. The
 *   answer carries the Angular page's content security policy.
 * - **The reload socket** is an `upgrade` request no API path claimed. It
 *   passes the same origin gate (`checkRequestOrigin`) before it is connected
 *   to the dev server.
 *
 * The `Host` header sent on is the dev server's own, so its host check passes
 * whatever name the browser used for Quilltap.
 */

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';

import { checkRequestOrigin } from '@/lib/api/request-origin';
import { requestUrl } from '@/lib/api/request-url';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { ANGULAR_PAGE_CONTENT_SECURITY_POLICY } from './security-headers';

const log = logger.child({ module: 'server-http-dev-proxy' });

/** Where `ng serve` listens unless `QUILLTAP_NG_DEV_URL` says otherwise. */
export const DEFAULT_NG_DEV_URL = 'http://127.0.0.1:4200';

/** Headers that belong to one connection and are never passed on. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** The dev server's address from `QUILLTAP_NG_DEV_URL`; throws when it is not an `http:` or `https:` URL. */
export function resolveNgDevUrl(value: string | undefined): URL {
  const raw = value?.trim() || DEFAULT_NG_DEV_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`QUILLTAP_NG_DEV_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`QUILLTAP_NG_DEV_URL must be an http: or https: URL: ${raw}`);
  }
  return url;
}

function unreachable(target: URL, error: unknown): Response {
  log.warn('The Angular dev server did not answer', { target: target.origin, error: getErrorMessage(error) });
  return new Response(
    `The Angular dev server is not answering at ${target.origin}.\n` +
      'Start it with `npm run dev:web`, or set QUILLTAP_NG_DEV_URL to where it listens.\n',
    {
      status: 502,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': ANGULAR_PAGE_CONTENT_SECURITY_POLICY,
      },
    },
  );
}

/** Answers a request that is not under `/api/` with the dev server's answer. */
export function createDevProxyHandler(
  target: URL,
  fetchImpl: typeof fetch = fetch,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const { pathname, search } = requestUrl(request);
    const upstreamUrl = new URL(pathname + search, target);

    // `fetch` sets Host from the URL. The body is asked for as it is, since
    // this server compresses on the way out.
    const headers = new Headers();
    for (const [name, value] of request.headers) {
      if (HOP_BY_HOP.has(name) || name === 'host' || name === 'accept-encoding' || name === 'content-length') continue;
      headers.set(name, value);
    }
    headers.set('accept-encoding', 'identity');

    const method = request.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD' && request.body !== null;
    let upstream: Response;
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method,
        headers,
        redirect: 'manual',
        signal: request.signal,
        ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
      } as RequestInit);
    } catch (error) {
      if (request.signal.aborted) throw error;
      return unreachable(target, error);
    }

    const answer = new Headers();
    for (const [name, value] of upstream.headers) {
      // The body below is already decoded, so its length and coding no longer describe it.
      if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'content-length') continue;
      answer.append(name, value);
    }
    answer.set('Content-Security-Policy', ANGULAR_PAGE_CONTENT_SECURITY_POLICY);
    log.debug('Page request answered by the Angular dev server', { method, pathname, status: upstream.status });
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: answer });
  };
}

function firstHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Ends an upgrade that will not be connected, with a short HTTP answer. */
function refuse(socket: Duplex, status: string): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Connects an `upgrade` request no API path claimed to the dev server (its reload socket). */
export function createDevProxyUpgrade(target: URL): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;

  return (req, socket, head) => {
    const url = req.url ?? '/';
    socket.on('error', (err) => log.debug('Dev proxy client socket error', { url, error: err.message }));

    const verdict = checkRequestOrigin(
      { host: firstHeader(req, 'host'), origin: firstHeader(req, 'origin'), secFetchSite: firstHeader(req, 'sec-fetch-site') },
      { requireSameOrigin: true },
    );
    if (!verdict.ok) {
      log.warn('Refused dev proxy upgrade', { url, reason: verdict.reason });
      refuse(socket, '403 Forbidden');
      return;
    }

    const upstream = send({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: url,
      method: 'GET',
      headers: { ...req.headers, host: target.host },
    });

    upstream.on('upgrade', (res, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${res.statusCode ?? 101} ${res.statusMessage ?? 'Switching Protocols'}`];
      for (let i = 0; i < res.rawHeaders.length; i += 2) lines.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length > 0) socket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.on('error', (err) => {
        log.debug('Dev proxy upstream socket error', { url, error: err.message });
        socket.destroy();
      });
      socket.on('close', () => upstreamSocket.destroy());
      upstreamSocket.on('close', () => socket.destroy());
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      log.debug('Dev proxy upgrade connected', { url });
    });
    upstream.on('response', (res) => {
      log.debug('The Angular dev server declined an upgrade', { url, status: res.statusCode });
      res.resume();
      refuse(socket, '502 Bad Gateway');
    });
    upstream.on('error', (err) => {
      log.debug('Dev proxy upgrade could not reach the Angular dev server', { url, error: err.message });
      refuse(socket, '502 Bad Gateway');
    });
    upstream.end();
  };
}
