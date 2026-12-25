/**
 * The parts of the server's listener, as functions, so a test can hold them on
 * a bare `http.Server` without the rest of `server/main.ts`: making the
 * server, taking the port (or saying plainly why it cannot be had), handing a
 * WebSocket upgrade to its handler, and the listener's share of the shutdown
 * drain.
 *
 * `server/main.ts` imports this statically and holds it for the life of the
 * process, so it is one of `DEV_RESTART_FILES` (`server/dev-restart.ts`).
 */

import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import type { Duplex } from 'node:stream';
import type { WebSocket, WebSocketServer } from 'ws';

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-listener' });

// ============================================================================
// The HTTP server
// ============================================================================

/**
 * The HTTP server, with no limit on how long a request's body may take.
 *
 * Node cuts a request off with a 408 when it has not arrived in full within
 * `requestTimeout`, five minutes by default, however steadily the bytes come:
 * a large backup sent to be restored over a slow link never got there.
 *
 * Set on the server, not passed to `createServer`: as an option, a
 * `requestTimeout` of 0 also takes `headersTimeout` down to 0. That one (60 s,
 * the headers only) and `keepAliveTimeout` (5 s, an idle connection between
 * requests) never touch a body on its way, and stay as Node sets them.
 */
export function createHttpServer(listener: RequestListener): Server {
  const server = createServer(listener);
  server.requestTimeout = 0;
  return server;
}

// ============================================================================
// The port
// ============================================================================

/** Where the server listens. */
export interface ListenAddress {
  port: number;
  hostname: string;
  /** `PORT` as it was given, for the message when it is not a port number. */
  portSetting?: string;
}

/** The port cannot be had. `message` is the whole story, for a person at a terminal. */
export class ListenError extends Error {
  readonly code: string | undefined;

  constructor(address: ListenAddress, cause: unknown) {
    super(describeListenFailure(address, cause), { cause });
    this.name = 'ListenError';
    this.code = (cause as NodeJS.ErrnoException | undefined)?.code;
  }
}

function describeListenFailure({ port, hostname, portSetting }: ListenAddress, cause: unknown): string {
  switch ((cause as NodeJS.ErrnoException | undefined)?.code) {
    case 'EADDRINUSE':
      return `Quilltap cannot start: port ${port} on ${hostname} is already in use by another program, or by a Quilltap that is already running. Stop that one, or start this one on another port (quilltap start --port <number>, or the PORT variable).`;
    case 'EACCES':
      return `Quilltap cannot start: this account may not listen on port ${port}. Choose another port, 1024 or higher (quilltap start --port <number>, or the PORT variable).`;
    case 'EADDRNOTAVAIL':
      return `Quilltap cannot start: ${hostname} is not an address of this computer, so it cannot listen on port ${port} there. Check QUILLTAP_HOST.`;
    case 'ERR_SOCKET_BAD_PORT':
      return `Quilltap cannot start: PORT is set to "${portSetting ?? port}", which is not a port number. Use a number from 1 to 65535.`;
    default:
      return `Quilltap cannot start: it could not listen on port ${port} on ${hostname} (${getErrorMessage(cause)}).`;
  }
}

/**
 * Open `server` at `address`. Resolves when it is listening; rejects with a
 * {@link ListenError} when it cannot be, which would otherwise be an
 * `'error'` event nobody hears: an uncaught exception.
 */
export async function openListener(server: NetServer, address: ListenAddress): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address.port, address.hostname, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    log.debug('Could not listen', { port: address.port, hostname: address.hostname, error: getErrorMessage(error) });
    throw new ListenError(address, error);
  }
}

/**
 * Prove the port can be had, by taking it and letting it go again. Run before
 * start-up, so a server that could never listen stops before it claims a
 * background job, or anything else. Another program can still take the port
 * between this and {@link openListener}, which answers for that itself.
 */
export async function provePortFree(address: ListenAddress): Promise<void> {
  // A client that is waiting for the server may connect in this moment; held
  // open, its connection would keep the probe from closing.
  const probe = createNetServer((socket) => socket.destroy());
  await openListener(probe, address);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  log.debug('The port is free', { port: address.port, hostname: address.hostname });
}

// ============================================================================
// WebSocket upgrades
// ============================================================================

export type UpgradeHandler = (ws: WebSocket, req: IncomingMessage) => Promise<void>;

/**
 * Dispatch one upgrade to a lazily-loaded handler module.
 *
 * The handlers are imported on each upgrade, as `server/app.ts` is on each
 * request, so a development save reaches them too. The bus and the PTY
 * manager keep their state process-wide (`processSingleton` and
 * `globalThis`), so a socket opened through one copy of a handler still
 * hears what a route publishes through another. Never imported at start:
 * the terminal handler reaches the PTY manager and the repositories, which
 * nothing before start-up may load.
 */
export function dispatchUpgrade(
  wss: WebSocketServer,
  label: string,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  load: () => Promise<UpgradeHandler>,
): void {
  const url = req.url ?? '';
  // Nothing owns this socket until `wss.handleUpgrade` runs, and the handler
  // module loads asynchronously first. A client that goes away in that window
  // (a page reload, a closed tab) resets the socket, and the request then
  // emits `error: aborted` (ECONNRESET). Unheard, that is an
  // uncaughtException and it takes the whole server down. Listen from the
  // first moment; `ws` attaches its own handlers once it takes the socket.
  const onEarlyError = (err: Error): void => {
    log.debug(`${label} WS upgrade aborted before handshake`, { url, error: err.message });
  };
  req.on('error', onEarlyError);
  socket.on('error', onEarlyError);
  load()
    .then((handle) => {
      if (socket.destroyed) {
        log.debug(`${label} WS client left before handshake; skipping`, { url });
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        // Before anything else, so an error on the socket is always handled.
        // `ws` closes the socket itself after one.
        ws.on('error', (err: Error) => {
          log.debug(`${label} WS error`, { url, error: err.message });
        });
        handle(ws, req).catch((err) => {
          log.error(`${label} WS upgrade error`, { url }, err as Error);
          try {
            ws.close(1011, 'internal error');
          } catch {
            // ignore
          }
        });
      });
    })
    .catch((err) => {
      log.error(`Failed to load ${label} WS handler`, { url }, err as Error);
      socket.destroy();
    });
}

/**
 * The upgraded sockets that are relayed to the Angular dev server rather than
 * accepted by our own WebSocket server, which knows nothing of them.
 */
export class RelayedSockets {
  private readonly sockets = new Set<Duplex>();

  add(socket: Duplex): void {
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
  }

  /** Drop every one; returns how many there were. */
  destroyAll(): number {
    const open = [...this.sockets];
    for (const socket of open) socket.destroy();
    return open.length;
  }
}

// ============================================================================
// Shutdown
// ============================================================================

/**
 * The HTTP part of the shutdown drain: close the WebSockets, stop accepting,
 * and let in-flight requests finish. The databases stay open until this (and
 * the job child's drain) is done or the drain window ends.
 */
export function drainListener(server: Server, wss: WebSocketServer, relayed: RelayedSockets): Promise<void> {
  return new Promise<void>((resolve) => {
    for (const ws of wss.clients) {
      try { ws.close(1001, 'server shutting down'); } catch { /* ignore */ }
    }
    wss.close();
    // An upgraded socket counts as an open connection until it closes, and a
    // page's reload socket has nothing to finish: left open, it held the
    // server until the drain window ran out.
    const relayedClosed = relayed.destroyAll();
    log.debug('Closing the listener', { relayedClosed });

    // `close` drops the connections idle at this moment; one whose request is
    // still running goes idle (keep-alive) when it finishes and would hold
    // the server open until its keep-alive timeout. Sweep those as they come.
    const sweep = setInterval(() => server.closeIdleConnections(), 250);
    sweep.unref();

    server.close((err) => {
      clearInterval(sweep);
      if (err) {
        // ERR_SERVER_NOT_RUNNING: a stop before `listen` — nothing to drain.
        log.debug('HTTP server was not listening at shutdown', { error: err.message });
      } else {
        log.info('HTTP server closed');
      }
      resolve();
    });
  });
}
