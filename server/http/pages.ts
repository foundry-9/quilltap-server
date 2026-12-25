/**
 * What answers a request that is not under `/api/`: the Angular app.
 *
 * - **Production**: the Angular build as static files (`server/http/static.ts`).
 * - **Development**: the Angular dev server, `ng serve`, behind this server
 *   (`server/http/dev-proxy.ts`).
 *
 * **Who holds what.** `server/main.ts` is evaluated once and reaches this
 * module only dynamically, so it holds no copy of it. What it holds is a
 * `PagesSource`: the dev server's address, or the build's file list. Each copy
 * of `server/app.ts` builds its pages handler over that with
 * `createPagesHandler`, so a development save of this file, of `static.ts` or
 * of `dev-proxy.ts` is served by the next request, and nothing is made twice.
 *
 * Design: docs/developer/features/v5-0-angular.md §5.2.
 */

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import { logger } from '@/lib/logger';
import { NG_DEV_PID_VARIABLE, NG_DEV_PROBLEM_VARIABLE, resolveNgDevUrl } from '@/server/ng-dev-url';

import { createDevProxyHandler, createDevProxyUpgrade } from './dev-proxy';
import {
  createStaticHandler,
  findStaticRoot,
  scanStaticRoot,
  STATIC_ROOT_CANDIDATES,
  type StaticFiles,
} from './static';

const log = logger.child({ module: 'server-http-pages' });

/** What answers a page request. */
export type PagesHandler = (request: Request) => Promise<Response>;

/**
 * What the pages are served from. `server/main.ts` makes one at start and
 * holds it for the life of the process; it is data, never code from this
 * module, so each copy of `server/app.ts` (one per development reload) builds
 * its own handler over it with {@link createPagesHandler}.
 */
export type PagesSource =
  /** Development: the Angular dev server the pages are relayed to; its process id when `npm run dev` started it, or why it could not. */
  | { devTarget: URL; devServerPid?: number; devServerProblem?: string }
  /** Production: the Angular build's files, listed at start. */
  | { files: StaticFiles };

/** The pages handler over a {@link PagesSource}. */
export function createPagesHandler(source: PagesSource): PagesHandler {
  if ('devTarget' in source) return createDevProxyHandler(source.devTarget, { ownPid: source.devServerPid, problem: source.devServerProblem });
  return createStaticHandler(source.files);
}

export interface PagesOptions {
  dev: boolean;
  /** Read once, here: `QUILLTAP_NG_DEV_URL` and `PORT`, and what `npm run dev` passes on. */
  env?: Record<string, string | undefined>;
  /** Where the Angular build is looked for. */
  cwd?: string;
}

/**
 * Makes the Angular app ready to serve: in development, resolves where its
 * dev server is; in production, lists the build's files, and throws when
 * there is no build. `server/main.ts` awaits it before start-up.
 */
export async function preparePages(options: PagesOptions): Promise<PagesSource> {
  const env = options.env ?? process.env;
  if (options.dev) {
    const devTarget = resolveNgDevUrl(env);
    const devServerPid = Number(env[NG_DEV_PID_VARIABLE]) || undefined;
    log.info('Serving the Angular app from its dev server', { target: devTarget.origin, startedByNpmRunDev: devServerPid !== undefined });
    return { devTarget, devServerPid, devServerProblem: env[NG_DEV_PROBLEM_VARIABLE] || undefined };
  }
  const root = await findStaticRoot(options.cwd);
  if (!root) {
    throw new Error(
      `There is no Angular build to serve (an index.html under ${STATIC_ROOT_CANDIDATES.join(' or ')}). Run \`npm run build\` first (or \`npm run build:web\` for the Angular app alone).`,
    );
  }
  const files = await scanStaticRoot(root);
  log.info('Serving the Angular app from its build', { root, files: files.size });
  return { files };
}

/**
 * Takes an `upgrade` request no API path claimed: relayed to the Angular dev
 * server (its reload socket) in development, refused otherwise.
 */
export function handlePageUpgrade(source: PagesSource | null, req: IncomingMessage, socket: Duplex, head: Buffer): void {
  if (source && 'devTarget' in source) {
    createDevProxyUpgrade(source.devTarget)(req, socket, head);
    return;
  }
  log.debug('Upgrade refused: no handler for this path', { url: req.url });
  socket.destroy();
}
