/**
 * What every request goes through: `handleRequest(request, { pages })`.
 *
 * In this order (docs/developer/features/v5-0-server.md §5.5):
 *
 * 1. **The origin gate.** `checkRequestOrigin` (`lib/api/request-origin.ts`),
 *    with `requireSameOrigin` for `/api/` paths, for every request, pages
 *    included. A refusal is a 403 `{ error: 'Forbidden', message: <reason> }`,
 *    logged; an `/api/` `OPTIONS` answers 204, since no CORS is offered.
 *    These are the answers `proxy.ts` gave before the 5.0 port's V3.
 * 2. **The router** (`server/http/router.ts`) for `/api/` paths; the `pages`
 *    handler the caller supplies for everything else. Until the 5.0 port's
 *    cutover that is Next's page renderer (`server/http/pages.ts`).
 *    A throw from either is a 500 with the one error body.
 * 3. **Security headers** (`server/http/security-headers.ts`), only where the
 *    response has not set the header itself.
 * 4. **Compression** (`server/http/compression.ts`).
 *
 * `server/main.ts` sends every request here through the Node bridge.
 */

import { checkRequestOrigin } from '@/lib/api/request-origin';
import { requestUrl } from '@/lib/api/request-url';
import { categoryErrorResponse, serverError } from '@/lib/api/responses';
import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { compressResponse } from './http/compression';
import { createNodeRequestListener } from './http/node-bridge';
import { createPagesHandlerFor, type NodePagesHandler, type PagesSource } from './http/pages';
import { ROUTE_TABLE } from './http/route-table.generated';
import { createRouter, type Router } from './http/router';
import { withSecurityHeaders } from './http/security-headers';

const log = logger.child({ module: 'server-app' });

/** An `http.Server` request listener over `handleRequest`. */
export type NodeRequestListener = ReturnType<typeof createNodeRequestListener>;

/** What answers a request that is not under `/api/`. */
export type PagesHandler = (request: Request) => Promise<Response>;

export interface HandleRequestOptions {
  /** Answers every path outside `/api/`. */
  pages: PagesHandler;
  /** The API router; the one over the generated route table when not given. */
  router?: Router;
}

/** The router over every route file. */
const apiRouter = createRouter(ROUTE_TABLE);

/** The origin gate's answer, or null when the request may go on. */
function gate(request: Request, pathname: string, isApi: boolean): Response | null {
  const verdict = checkRequestOrigin(
    {
      host: request.headers.get('host'),
      origin: request.headers.get('origin'),
      secFetchSite: request.headers.get('sec-fetch-site'),
    },
    { requireSameOrigin: isApi },
  );
  if (!verdict.ok) {
    log.warn('Refused request', { method: request.method, pathname, reason: verdict.reason });
    return categoryErrorResponse('Forbidden', verdict.reason, 403);
  }
  // Same-origin preflight: nothing to grant, since no CORS is offered.
  if (isApi && request.method.toUpperCase() === 'OPTIONS') return new Response(null, { status: 204 });
  return null;
}

async function route(request: Request, isApi: boolean, options: HandleRequestOptions): Promise<Response> {
  try {
    return isApi ? await (options.router ?? apiRouter).handle(request) : await options.pages(request);
  } catch (error) {
    log.error('Request failed before it was answered', { method: request.method, url: request.url }, toError(error));
    return serverError();
  }
}

/** Answers one request: gate, route, security headers, compression. */
export async function handleRequest(request: Request, options: HandleRequestOptions): Promise<Response> {
  const { pathname } = requestUrl(request);
  const isApi = pathname.startsWith('/api/');
  log.debug('Request', { method: request.method, pathname });

  const answered = gate(request, pathname, isApi) ?? (await route(request, isApi, options));
  return compressResponse(request, withSecurityHeaders(answered));
}

/**
 * The `http.Server` request listener `server/main.ts` serves with: the Node
 * bridge over `handleRequest`, whose pages handler is `pages()`'s, given the
 * Node request and response. `pages()` is read per request because Next's
 * handler exists only once `next()` has been called; a page request before
 * then is a 500.
 */
export function createAppRequestListener(
  pages: () => NodePagesHandler | null,
  router?: Router,
): NodeRequestListener {
  return createNodeRequestListener((request, node) =>
    handleRequest(request, {
      router,
      pages: (pageRequest) => {
        const handler = pages();
        if (!handler) throw new Error('A page request arrived before the pages were prepared');
        return handler(pageRequest, node);
      },
    }),
  );
}

/**
 * The listener `server/main.ts` serves with: {@link createAppRequestListener}
 * with the pages handler made here over what `source()` gives once the UI
 * exists: Next's own request handler for `react`, the Angular dev server's
 * address or the Angular build's file list for `angular`
 * (`server/http/pages.ts`). Made here and not in `server/main.ts` so that each
 * copy of this module, and so each development reload of it, uses the pages
 * handler and security headers it was loaded with.
 */
export function createServerRequestListener(source: () => PagesSource | null): NodeRequestListener {
  let wrapped: PagesSource | null = null;
  let pages: NodePagesHandler | null = null;
  return createAppRequestListener(() => {
    const current = source();
    if (!current) return null;
    if (current !== wrapped) {
      wrapped = current;
      pages = createPagesHandlerFor(current);
    }
    return pages;
  });
}
