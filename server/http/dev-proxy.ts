/**
 * The Angular dev server behind the Node server (the Angular UI in
 * development; 5.0 port, spec 2 §5.2).
 *
 * `npm run dev` starts `ng serve` (`server/dev-angular.ts`). It listens on `QUILLTAP_NG_DEV_URL` (by
 * default 1,200 above Quilltap's own port: 4200 for 3000) and the browser never talks to it: every request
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
import { isPidAlive } from '@/lib/database/backends/sqlite/instance-lock-core';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { ANGULAR_PAGE_CONTENT_SECURITY_POLICY } from './security-headers';

const log = logger.child({ module: 'server-http-dev-proxy' });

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

/** What stands in for a page while the dev server does not answer. */
function standIn(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': ANGULAR_PAGE_CONTENT_SECURITY_POLICY,
      ...extra,
    },
  });
}

/**
 * The answer when the dev server cannot be reached. `ng serve` opens its port
 * only after its first successful build, so one that `npm run dev` started and
 * that is still running is compiling, or waiting for an error to be fixed.
 */
function unreachable(target: URL, error: unknown, { ownPid, problem }: DevProxyOptions): Response {
  const context = { target: target.origin, error: getErrorMessage(error) };
  if (ownPid !== undefined && isPidAlive(ownPid)) {
    log.debug('The Angular dev server is still starting', context);
    return standIn(
      503,
      'The Angular app is being built, which takes a moment the first time.\n' +
        'This page tries again by itself every two seconds.\n\n' +
        'If it does not go away, look for an error in the terminal that runs `npm run dev`, on the lines marked [ng].\n',
      { Refresh: '2', 'Retry-After': '2' },
    );
  }
  log.warn('The Angular dev server did not answer', context);
  if (problem !== undefined) return standIn(502, `The Angular app is not running.\n${problem}\n`);
  if (ownPid !== undefined) {
    return standIn(
      502,
      'The Angular dev server has stopped.\n' +
        'Its last output is in the terminal that runs `npm run dev`, on the lines marked [ng]. Stop `npm run dev` and start it again.\n',
    );
  }
  return standIn(
    502,
    `The Angular dev server is not answering at ${target.origin}.\n` +
      'Start it with `npm run dev:web`, or set QUILLTAP_NG_DEV_URL to where it listens. `npm run dev` starts one itself when nothing answers there as it starts.\n',
  );
}

export interface DevProxyOptions {
  /** The dev server's process id, when `npm run dev` started it. */
  ownPid?: number;
  /** Why `npm run dev` could not start one, and the cure. */
  problem?: string;
  fetchImpl?: typeof fetch;
}

/** Answers a request that is not under `/api/` with the dev server's answer. */
export function createDevProxyHandler(
  target: URL,
  { ownPid, problem, fetchImpl = fetch }: DevProxyOptions = {},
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
      return unreachable(target, error, { ownPid, problem });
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
