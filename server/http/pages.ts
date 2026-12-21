/**
 * What answers a request that is not under `/api/`, chosen once at start by
 * `QUILLTAP_UI` (`createUiPages`; 5.0 port, spec 2 §5.2):
 *
 * - **`react`** (the default until the cutover, spec 4 C2): Next's page
 *   renderer, as below.
 * - **`angular`, production**: the Angular build as static files
 *   (`server/http/static.ts`). Next is never loaded.
 * - **`angular`, development**: the Angular dev server, `ng serve`, behind
 *   this server (`server/http/dev-proxy.ts`). Next is never loaded.
 *
 * Any other value stops the server at start. The two UIs never run against
 * one instance from two servers: the instance lock refuses the second.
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
 * Design: docs/developer/features/v5-0-server.md §5.5 (last paragraph);
 * docs/developer/features/v5-0-angular.md §5.2.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { createDevProxyHandler, createDevProxyUpgrade, resolveNgDevUrl } from './dev-proxy';
import { alreadySent, type NodeBindings } from './node-bridge';
import { SECURITY_HEADERS } from './security-headers';
import { createStaticHandler, findStaticRoot, scanStaticRoot, STATIC_ROOT_CANDIDATES } from './static';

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

/** The two UIs one server can serve until the cutover. */
export type QuilltapUi = 'react' | 'angular';

/** The UI `QUILLTAP_UI` names: `react` when unset or empty; throws on any value but `react` and `angular`. */
export function resolveUi(value: string | undefined): QuilltapUi {
  const ui = value?.trim().toLowerCase() ?? '';
  if (ui === '' || ui === 'react') return 'react';
  if (ui === 'angular') return 'angular';
  throw new Error(`QUILLTAP_UI must be "react" or "angular", not "${value}"`);
}

/** What `server/main.ts` needs from the UI it serves. */
export interface UiPages {
  ui: QuilltapUi;
  /** Answers every request outside `/api/`. */
  handler: NodePagesHandler;
  /** Makes the UI ready to serve; `server/start.ts` awaits it before start-up runs. */
  prepare: () => Promise<void>;
  /**
   * Takes an `upgrade` request no API path claimed. Absent for `react`: Next
   * attaches its own listener to the server for its reload socket.
   */
  upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
}

export interface UiPagesOptions {
  dev: boolean;
  hostname: string;
  port: number;
  /** The HTTP server, handed to Next so it can attach its upgrade listener. */
  server: Server;
  /** Read once, here: `QUILLTAP_UI` and `QUILLTAP_NG_DEV_URL`. */
  env?: Record<string, string | undefined>;
  /** Where the Angular build is looked for. */
  cwd?: string;
}

/** Reads `QUILLTAP_UI` once and builds the pages handler for the UI it names. */
export async function createUiPages(options: UiPagesOptions): Promise<UiPages> {
  const env = options.env ?? process.env;
  const ui = resolveUi(env.QUILLTAP_UI);
  log.debug('UI chosen', { ui, dev: options.dev });

  if (ui === 'react') {
    const { default: next } = await import('next');
    const app = next({ dev: options.dev, hostname: options.hostname, port: options.port, httpServer: options.server });
    return {
      ui,
      handler: createPagesHandler(app.getRequestHandler() as NextRequestHandler),
      prepare: () => app.prepare(),
    };
  }

  if (options.dev) {
    const target = resolveNgDevUrl(env.QUILLTAP_NG_DEV_URL);
    const handler = createDevProxyHandler(target);
    return {
      ui,
      handler: (request) => handler(request),
      prepare: async () => {
        log.info('Serving the Angular app from its dev server; run `npm run dev:web` beside this server', {
          target: target.origin,
        });
      },
      upgrade: createDevProxyUpgrade(target),
    };
  }

  let serve: ((request: Request) => Promise<Response>) | null = null;
  return {
    ui,
    handler: (request) => {
      if (!serve) throw new Error('A page request arrived before the Angular build was read');
      return serve(request);
    },
    prepare: async () => {
      const root = await findStaticRoot(options.cwd);
      if (!root) {
        throw new Error(
          `QUILLTAP_UI=angular, but there is no Angular build (an index.html under ${STATIC_ROOT_CANDIDATES.join(' or ')}). Run \`npm run build:web\` first.`,
        );
      }
      const files = await scanStaticRoot(root);
      serve = createStaticHandler(files);
      log.info('Serving the Angular app from its build', { root, files: files.size });
    },
    // Nothing but the two API paths takes an upgrade here.
    upgrade: (req, socket) => {
      log.debug('Upgrade refused: no handler for this path', { url: req.url });
      socket.destroy();
    },
  };
}
