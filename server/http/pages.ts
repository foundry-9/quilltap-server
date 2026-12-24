/**
 * What answers a request that is not under `/api/`, chosen once at start by
 * `QUILLTAP_UI` (`resolveUi` in `server/ui-choice.ts`, called by
 * `server/main.ts`; 5.0 port, spec 2 §5.2):
 *
 * - **`react`**: Next's page renderer, as below, until React is deleted
 *   (spec 4 C3).
 * - **`angular`** (the default since spec 4 C2), **production**: the Angular build as static files
 *   (`server/http/static.ts`). Next is never loaded.
 * - **`angular`, development**: the Angular dev server, `ng serve`, behind
 *   this server (`server/http/dev-proxy.ts`). Next is never loaded.
 *
 * Any other value stops the server at start. The two UIs never run against
 * one instance from two servers: the instance lock refuses the second.
 *
 * **Who holds what.** `server/main.ts` is evaluated once and reaches this
 * module only dynamically, so it holds no copy of it. What it holds is a
 * `PagesSource`: Next's own handler, the dev server's address, or the build's
 * file list. Each copy of `server/app.ts` builds its pages handler over that
 * with `createPagesHandlerFor`, so a development save of this file, of
 * `static.ts` or of `dev-proxy.ts` is served by the next request, and nothing
 * is made twice.
 *
 * **Next's pages.** `handleRequest` (`server/app.ts`) has already passed the
 * request through the origin gate. Next writes its answer straight to the
 * Node response, so the handler needs the Node request and response the
 * bridge carries (`NodeBindings`), and answers `handleRequest` with
 * `alreadySent()`, which tells the bridge to write nothing.
 *
 * **Security headers first.** The seven static headers and the page policy
 * (`server/http/security-headers.ts`) are set on the Node response before Next
 * runs, so a header Next sets itself replaces ours: a response's own header
 * wins, as it does on the API. This replaces `next.config.js` `headers()`.
 *
 * **The standalone tree.** In production `server/main.ts` calls
 * `prepareStandaloneNextConfig` (`server/http/next-standalone.ts`) before it
 * creates Next.
 *
 * Design: docs/developer/features/v5-0-server.md §5.5 (last paragraph), §5.8;
 * docs/developer/features/v5-0-angular.md §5.2.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { NG_DEV_PID_VARIABLE, NG_DEV_PROBLEM_VARIABLE, resolveNgDevUrl } from '@/server/ui-choice';

import { createDevProxyHandler, createDevProxyUpgrade } from './dev-proxy';
import { alreadySent, type NodeBindings } from './node-bridge';
import { SECURITY_HEADERS } from './security-headers';
import {
  createStaticHandler,
  findStaticRoot,
  scanStaticRoot,
  STATIC_ROOT_CANDIDATES,
  type StaticFiles,
} from './static';

const log = logger.child({ module: 'server-http-pages' });

/** Next's request handler (`next(...).getRequestHandler()`), as this module calls it. */
export type NextRequestHandler = (incoming: IncomingMessage, outgoing: ServerResponse) => Promise<void>;

/** What answers a page request, given the Node request and response behind it. */
export type NodePagesHandler = (request: Request, node: NodeBindings) => Promise<Response>;

/** Sets every security header the Node response does not already carry. */
export function setSecurityHeaders(outgoing: ServerResponse): void {
  for (const [name, value] of SECURITY_HEADERS) {
    if (!outgoing.hasHeader(name)) outgoing.setHeader(name, value);
  }
}

/** The pages handler over Next's request handler. */
export function createPagesHandler(nextHandle: NextRequestHandler): NodePagesHandler {
  return async (request, { incoming, outgoing }) => {
    log.debug('Page request handed to Next', { method: request.method, url: incoming.url });
    setSecurityHeaders(outgoing);
    try {
      await nextHandle(incoming, outgoing);
    } catch (error) {
      // Before Next has written anything, the caller answers 500 with the one
      // error body. After, the head is gone: end what Next started.
      if (!outgoing.headersSent) throw error;
      log.error('Next failed after it began the response', { url: incoming.url }, toError(error));
      if (!outgoing.writableEnded) outgoing.end();
    }
    return alreadySent();
  };
}

export { resolveUi, type QuilltapUi } from '@/server/ui-choice';

/**
 * What the pages are served from. `server/main.ts` makes one at start and
 * holds it for the life of the process; it is data and Next's own handler,
 * never code from this module, so each copy of `server/app.ts` (one per
 * development reload) builds its own handler over it with
 * {@link createPagesHandlerFor}.
 */
export type PagesSource =
  | { ui: 'react'; nextHandle: NextRequestHandler }
  /** Development: the Angular dev server the pages are relayed to; its process id when `npm run dev` started it, or why it could not. */
  | { ui: 'angular'; devTarget: URL; devServerPid?: number; devServerProblem?: string }
  /** Production: the Angular build's files, listed at start. */
  | { ui: 'angular'; files: StaticFiles };

/** The pages handler over a {@link PagesSource}. */
export function createPagesHandlerFor(source: PagesSource): NodePagesHandler {
  if (source.ui === 'react') return createPagesHandler(source.nextHandle);
  const serve = 'devTarget' in source ? createDevProxyHandler(source.devTarget, { ownPid: source.devServerPid, problem: source.devServerProblem }) : createStaticHandler(source.files);
  return (request) => serve(request);
}

export interface AngularPagesOptions {
  dev: boolean;
  /** Read once, here: `QUILLTAP_NG_DEV_URL` and `PORT`, and what `npm run dev` passes on. */
  env?: Record<string, string | undefined>;
  /** Where the Angular build is looked for. */
  cwd?: string;
}

/**
 * Makes the Angular app ready to serve: in development, resolves where its
 * dev server is; in production, lists the build's files, and throws when
 * there is no build. `server/main.ts` awaits it where it awaits Next's
 * `prepare()` for `react`.
 */
export async function prepareAngularPages(options: AngularPagesOptions): Promise<PagesSource> {
  const env = options.env ?? process.env;
  if (options.dev) {
    const devTarget = resolveNgDevUrl(env);
    const devServerPid = Number(env[NG_DEV_PID_VARIABLE]) || undefined;
    log.info('Serving the Angular app from its dev server', { target: devTarget.origin, startedByNpmRunDev: devServerPid !== undefined });
    return { ui: 'angular', devTarget, devServerPid, devServerProblem: env[NG_DEV_PROBLEM_VARIABLE] || undefined };
  }
  const root = await findStaticRoot(options.cwd);
  if (!root) {
    throw new Error(
      `There is no Angular build to serve (an index.html under ${STATIC_ROOT_CANDIDATES.join(' or ')}). Run \`npm run build\` first (or \`npm run build:web\` for the Angular app alone).`,
    );
  }
  const files = await scanStaticRoot(root);
  log.info('Serving the Angular app from its build', { root, files: files.size });
  return { ui: 'angular', files };
}

/**
 * Takes an `upgrade` request no API path claimed, when the UI is `angular`:
 * relayed to the Angular dev server (its reload socket) in development,
 * refused otherwise. For `react` Next attaches its own listener and this is
 * never called.
 */
export function handleAngularUpgrade(source: PagesSource | null, req: IncomingMessage, socket: Duplex, head: Buffer): void {
  if (source && source.ui === 'angular' && 'devTarget' in source) {
    createDevProxyUpgrade(source.devTarget)(req, socket, head);
    return;
  }
  log.debug('Upgrade refused: no handler for this path', { url: req.url });
  socket.destroy();
}
