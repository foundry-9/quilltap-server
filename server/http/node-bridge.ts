/**
 * The bridge between Node's `http` and web-standard `Request` / `Response`.
 *
 * The only file that imports `@hono/node-server` (decision D4: one small
 * library for the bridge, no framework). `createNodeRequestListener(handle)`
 * is an `http.Server` request listener that turns each
 * `(IncomingMessage, ServerResponse)` into `handle(request)` and writes the
 * `Response` back. What it guarantees, each pinned by
 * `__tests__/integration/server/node-bridge.test.ts` against a real listener:
 *
 * 1. A streamed body is written as it is produced, with no `Content-Length`.
 * 2. A client that goes away aborts `request.signal`, and the response stream
 *    is cancelled.
 * 3. A request body streams: `request.body.getReader()` reads it as it
 *    arrives, so a multi-gigabyte upload holds memory flat.
 * 4. `request.formData()` parses a multipart upload.
 * 5. Back-pressure holds: a slow reader does not make the server buffer a
 *    fast stream without bound.
 * 6. The globals are untouched. The package can replace the global `Request`
 *    and `Response` with lightweight classes of its own; that option is off,
 *    so `instanceof Response` and `Response.json` mean what they mean in Node.
 * 7. A handler that throws before it answers gets a 500 with the one error
 *    body (`serverError()`); one whose body fails after the head is sent ends
 *    the connection.
 * 8. `204` and `304` carry no body, and neither does `HEAD`.
 *
 * The handler also receives the Node request and response (`NodeBindings`).
 * Only `server/http/pages.ts` uses them: it lets Next write its page straight
 * to the Node response and answers with `alreadySent()`, a bodiless response
 * carrying the package's `x-hono-already-sent` header, which tells the bridge
 * the answer has been written and to write nothing.
 *
 * No body size limit is added (v5-0-server.md §5.4).
 *
 * Design: docs/developer/features/v5-0-server.md §5.4.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { getRequestListener, type HttpBindings } from '@hono/node-server';

import { serverError } from '@/lib/api/responses';
import { toError } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-http-node-bridge' });

/** The Node request and response behind a `Request`. */
export interface NodeBindings {
  incoming: IncomingMessage;
  outgoing: ServerResponse;
}

/** What answers one request. */
export type FetchHandler = (request: Request, node: NodeBindings) => Promise<Response>;

/** The header the package reads as "the response has been written already". */
export const ALREADY_SENT_HEADER = 'x-hono-already-sent';

/** The answer for a request whose response was written to the Node response directly. */
export function alreadySent(): Response {
  return new Response(null, { headers: { [ALREADY_SENT_HEADER]: '1' } });
}

/** An `http.Server` request listener over `handle`. */
export function createNodeRequestListener(
  handle: FetchHandler,
): (incoming: IncomingMessage, outgoing: ServerResponse) => Promise<void> {
  return getRequestListener(
    async (request: Request, env): Promise<Response> => {
      try {
        const { incoming, outgoing } = env as HttpBindings;
        return await handle(request, { incoming, outgoing });
      } catch (error) {
        log.error('Request handler threw before answering', { method: request.method, url: request.url }, toError(error));
        return serverError();
      }
    },
    { overrideGlobalObjects: false },
  );
}
