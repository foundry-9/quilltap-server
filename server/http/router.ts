/**
 * The API router: a request path and method to a route module's export.
 *
 * Rows come from the generated route table (`route-table.generated.ts`, written
 * by `scripts/generate-route-table.ts`), one per `route.ts`. A path is matched
 * by the one matching function the contract registry also uses
 * (`lib/api/contract/route-pattern.ts`), so the router and `matchRoute` agree on
 * every registry route; the router also holds the route families the registry
 * does not (`/api/plugin-routes/[...path]`, `/api/themes/fonts/[...path]`,
 * `/api/themes/assets/[...path]`).
 *
 * - **Routes load on first use.** A row's `load()` runs when a path first
 *   matches it, and the promise is kept, so a module loads once. A load that
 *   fails is forgotten, and the next request tries again. Nothing loads at
 *   start-up, so `/api/health` answers whatever another route's imports do.
 * - **Method dispatch.** The module's export named for the method is called as
 *   `(request, { params: Promise.resolve(params) })`, the shape every request
 *   wrapper takes. `HEAD` with no `HEAD` export is answered by `GET` with the
 *   body dropped. No export for the method answers 405 with `Allow`.
 * - **Not found.** A path that matches no row answers 404 with the one error
 *   body (`notFound()`); a path segment that is not valid percent-encoding
 *   answers 400.
 *
 * Design: docs/developer/features/v5-0-server.md §5.2.
 */

import {
  bestMatch,
  pathSegments,
  RouteParamDecodeError,
  routeParams,
  type RouteParams,
  type RouteSegment,
} from '@/lib/api/contract/route-pattern';
import { requestUrl } from '@/lib/api/request-url';
import { badRequest, notFound } from '@/lib/api/responses';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-http-router' });

/** One route file, as the generated table lists it. */
export interface RouteRow {
  /** The route as a URL pattern, `/api` and its directory under `server/routes`: `/api/v1/characters/[id]`. */
  readonly pattern: string;
  /** The route file, from the repository root. */
  readonly file: string;
  /** `pattern`, compiled by `compileRoutePattern`. */
  readonly segments: readonly RouteSegment[];
  /** Imports the route module. */
  readonly load: () => Promise<unknown>;
}

/** What a route module's method export is called with. */
export interface RouteHandlerContext {
  params: Promise<RouteParams>;
}

export type RouteHandler = (request: Request, context: RouteHandlerContext) => Response | Promise<Response>;

/** The methods a route module may export, in the order `Allow` lists them. */
export const ROUTE_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'] as const;
export type RouteMethod = (typeof ROUTE_METHODS)[number];

/** A path's row and the params it fills. */
export interface RouteMatch {
  row: RouteRow;
  params: RouteParams;
}

export interface Router {
  /** The row `pathname` matches, with its params, or null. Throws `RouteParamDecodeError` on a bad segment. */
  match(pathname: string): RouteMatch | null;
  /** The row's module, loaded once and kept. */
  load(row: RouteRow): Promise<Record<string, unknown>>;
  /** Answers an `/api` request: the matched module's export for the method, 404, 405 or 400. */
  handle(request: Request): Promise<Response>;
}

/** The method exports a module has, with `HEAD` when it has `GET`, and `OPTIONS`, which the origin gate answers. */
function allowedMethods(mod: Record<string, unknown>): string {
  const allowed = new Set<string>(ROUTE_METHODS.filter((m) => typeof mod[m] === 'function'));
  if (allowed.has('GET')) allowed.add('HEAD');
  allowed.add('OPTIONS');
  return ROUTE_METHODS.filter((m) => allowed.has(m)).join(', ');
}

/** The same answer with no body: a `HEAD` answered by `GET`. */
function withoutBody(response: Response): Response {
  if (response.body) void response.body.cancel().catch(() => undefined);
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** A router over `rows`. Each router keeps its own loaded modules. */
export function createRouter(rows: readonly RouteRow[]): Router {
  const loaded = new Map<RouteRow, Promise<Record<string, unknown>>>();

  function load(row: RouteRow): Promise<Record<string, unknown>> {
    let pending = loaded.get(row);
    if (!pending) {
      log.debug('Loading route module', { pattern: row.pattern, file: row.file });
      pending = row.load().then((mod) => mod as Record<string, unknown>);
      loaded.set(row, pending);
      pending.catch((error: unknown) => {
        if (loaded.get(row) === pending) loaded.delete(row);
        log.debug('Route module failed to load; the next request will try again', {
          pattern: row.pattern,
          error: String(error),
        });
      });
    }
    return pending;
  }

  function match(pathname: string): RouteMatch | null {
    const parts = pathSegments(pathname);
    const row = bestMatch(rows, parts);
    return row ? { row, params: routeParams(row.segments, parts) } : null;
  }

  async function handle(request: Request): Promise<Response> {
    const { pathname } = requestUrl(request);
    const method = request.method.toUpperCase();

    let found: RouteMatch | null;
    try {
      found = match(pathname);
    } catch (error) {
      if (!(error instanceof RouteParamDecodeError)) throw error;
      log.debug('Path segment did not decode', { method, pathname, segment: error.segment });
      return badRequest('The request path is not valid percent-encoding.');
    }
    if (!found) {
      log.debug('No API route matches', { method, pathname });
      return notFound();
    }

    const mod = await load(found.row);
    let handler = mod[method];
    let dropBody = false;
    if (typeof handler !== 'function' && method === 'HEAD' && typeof mod.GET === 'function') {
      handler = mod.GET;
      dropBody = true;
    }
    if (typeof handler !== 'function') {
      const allow = allowedMethods(mod);
      log.debug('Method not allowed', { method, pattern: found.row.pattern, allow });
      return new Response(null, { status: 405, headers: { Allow: allow } });
    }

    log.debug('API route matched', { method, pattern: found.row.pattern });
    const response = await (handler as RouteHandler)(request, { params: Promise.resolve(found.params) });
    if (!(response instanceof Response)) {
      throw new Error(`${found.row.file} ${method} returned no Response`);
    }
    return dropBody ? withoutBody(response) : response;
  }

  return { match, load, handle };
}
