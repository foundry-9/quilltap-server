/**
 * What answers a request that is not under `/api/`: Next's page renderer,
 * until the 5.0 port's cutover (spec 4 C3) replaces it with static files.
 *
 * `handleRequest` (`server/app.ts`) has already passed the request through the
 * origin gate. Next writes its answer straight to the Node response, so the
 * handler needs the Node request and response the bridge carries
 * (`NodeBindings`), and answers `handleRequest` with `alreadySent()`, which
 * tells the bridge to write nothing.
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
 * Design: docs/developer/features/v5-0-server.md §5.5 (last paragraph), §5.8.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { alreadySent, type NodeBindings } from './node-bridge';
import { SECURITY_HEADERS } from './security-headers';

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
