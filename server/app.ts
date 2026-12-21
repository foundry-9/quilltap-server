/**
 * What every request goes through: `handleRequest(request, { pages })`.
 *
 * In this order (docs/developer/features/v5-0-server.md §5.5):
 *
 * 1. **The origin gate.** `checkRequestOrigin` (`lib/api/request-origin.ts`),
 *    with `requireSameOrigin` for `/api/` paths, for every request, pages
 *    included. A refusal is a 403 `{ error: 'Forbidden', message: <reason> }`,
 *    logged; an `/api/` `OPTIONS` answers 204, since no CORS is offered.
 *    `proxy.ts` gives the same answers while Next serves the API.
 * 2. **The router** (`server/http/router.ts`) for `/api/` paths; the `pages`
 *    handler the caller supplies for everything else. Until the 5.0 port's
 *    cutover that is Next's page renderer (`server/http/pages.ts`, from V3).
 *    A throw from either is a 500 with the one error body.
 * 3. **Security headers** (`server/http/security-headers.ts`), only where the
 *    response has not set the header itself.
 * 4. **Compression** (`server/http/compression.ts`).
 *
 * Nothing calls this outside tests until V3 wires the listener to it.
 */

import { checkRequestOrigin } from '@/lib/api/request-origin';
import { requestUrl } from '@/lib/api/request-url';
import { categoryErrorResponse, serverError } from '@/lib/api/responses';
import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { compressResponse } from './http/compression';
import { ROUTE_TABLE } from './http/route-table.generated';
import { createRouter, type Router } from './http/router';
import { withSecurityHeaders } from './http/security-headers';

const log = logger.child({ module: 'server-app' });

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
