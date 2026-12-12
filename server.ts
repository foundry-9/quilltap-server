import { createServer, type IncomingMessage } from 'node:http';
import next from 'next';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Duplex } from 'node:stream';
import { logger } from './lib/logger';
import {
  installProcessLifecycleHandlers,
  registerShutdownDrain,
  tearDownAndExit,
} from './lib/process-lifecycle';

import { resolveBindAddress } from './lib/net/bind-address';

const dev = process.env.NODE_ENV !== 'production';
// Loopback by default: Quilltap has no login, so listening on every interface
// hands the whole API to anyone on the network. QUILLTAP_HOST opts in to a
// wider bind; HOSTNAME counts only when it holds an IP address or `localhost`
// (what a launcher or the Docker image sets), never a machine's name.
const bind = resolveBindAddress({
  quilltapHost: process.env.QUILLTAP_HOST,
  hostname: process.env.HOSTNAME,
});
const hostname = bind.address;
const port = Number(process.env.PORT ?? 3000);

const moduleLogger = logger.child({ module: 'server' });

/** Say once, at start-up, what the bind address is and where it came from. */
function logBindAddress(): void {
  moduleLogger.debug('Bind address decided', {
    address: bind.address,
    source: bind.source,
    loopback: bind.loopback,
  });
  if (bind.ignoredHostname !== undefined) {
    moduleLogger.info(
      'HOSTNAME was not used as a bind address because it is not an IP address or localhost; set QUILLTAP_HOST to choose the bind address',
      { hostnameValue: bind.ignoredHostname, address: bind.address },
    );
  }
  if (!bind.loopback) {
    moduleLogger.warn(
      'Quilltap is listening on an address other than loopback. It has no login: everyone who can reach this address has the whole instance',
      { address: bind.address, source: bind.source },
    );
  }
}

const wss = new WebSocketServer({ noServer: true });

async function main(): Promise<void> {
  // Stop signals and fatal errors go through one ordered shutdown: drain (this
  // server's in-flight requests, the job child's in-flight jobs), then close
  // the databases and release the instance lock, then exit. Installed before
  // Next starts so a signal during start-up is handled the same way.
  installProcessLifecycleHandlers();
  logBindAddress();

  // Create the HTTP server first so we can hand it to Next; this lets Next
  // attach its own upgrade listener (HMR, dev RSC) at prepare time rather
  // than lazily on the first request.
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      moduleLogger.error('Request handler error', { url: req.url }, err as Error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal server error');
      }
    });
  });

  // The HTTP part of the shutdown drain: close the WebSockets, stop
  // accepting, and let in-flight requests finish. The databases stay open
  // until this (and the job child's drain) is done or the drain window ends.
  registerShutdownDrain('http server', () => new Promise<void>((resolve) => {
    for (const ws of wss.clients) {
      try { ws.close(1001, 'server shutting down'); } catch { /* ignore */ }
    }
    wss.close();

    // `close` drops the connections idle at this moment; one whose request is
    // still running goes idle (keep-alive) when it finishes and would hold
    // the server open until its keep-alive timeout. Sweep those as they come.
    const sweep = setInterval(() => server.closeIdleConnections(), 250);
    sweep.unref();

    server.close((err) => {
      clearInterval(sweep);
      if (err) {
        // ERR_SERVER_NOT_RUNNING: a stop before `listen` — nothing to drain.
        moduleLogger.debug('HTTP server was not listening at shutdown', { error: err.message });
      } else {
        moduleLogger.info('HTTP server closed');
      }
      resolve();
    });
  }));

  const app = next({ dev, hostname, port, httpServer: server });
  const handle = app.getRequestHandler();

  await app.prepare();

  // Dispatch one upgrade to a lazily-loaded handler module.
  //
  // Lazy so config-only environments (build, lint) don't drag in node-pty and
  // friends. The `.js` extension is required for Node's ESM resolution at
  // runtime: esbuild keeps these imports external (--external:./lib/...), so we
  // get a native dynamic import that needs the explicit suffix even though the
  // source is .ts.
  const dispatchUpgrade = (
    label: string,
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    load: () => Promise<(ws: WebSocket, req: IncomingMessage) => Promise<void>>,
  ): void => {
    const url = req.url ?? '';
    // Nothing owns this socket until `wss.handleUpgrade` runs, and the handler
    // module loads asynchronously first. A client that goes away in that window
    // (a page reload, a closed tab) resets the socket, and the request then
    // emits `error: aborted` (ECONNRESET). Unheard, that is an
    // uncaughtException and it takes the whole server down. Listen from the
    // first moment; `ws` attaches its own handlers once it takes the socket.
    const onEarlyError = (err: Error): void => {
      moduleLogger.debug(`${label} WS upgrade aborted before handshake`, {
        url,
        error: err.message,
      });
    };
    req.on('error', onEarlyError);
    socket.on('error', onEarlyError);
    load()
      .then((handle) => {
        if (socket.destroyed) {
          moduleLogger.debug(`${label} WS client left before handshake; skipping`, { url });
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          handle(ws, req).catch((err) => {
            moduleLogger.error(`${label} WS upgrade error`, { url }, err as Error);
            try {
              ws.close(1011, 'internal error');
            } catch {
              // ignore
            }
          });
        });
      })
      .catch((err) => {
        moduleLogger.error(`Failed to load ${label} WS handler`, { url }, err as Error);
        socket.destroy();
      });
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = req.url ?? '';
    // Terminal WebSocket: /api/v1/terminals/[id]/stream
    if (/^\/api\/v1\/terminals\/[^/]+\/stream(\?|$)/.test(url)) {
      dispatchUpgrade('Terminal', req, socket, head, () =>
        import('./lib/terminal/ws.js').then((m) => m.handleTerminalUpgrade),
      );
      return;
    }
    // Realtime invalidation WebSocket: /api/v1/system/realtime/stream
    if (/^\/api\/v1\/system\/realtime\/stream(\?|$)/.test(url)) {
      dispatchUpgrade('Realtime', req, socket, head, () =>
        import('./lib/realtime/ws.js').then((m) => m.handleRealtimeUpgrade),
      );
      return;
    }
    // Other upgrades (Next HMR, dev RSC, devtools) are handled by Next's own
    // upgrade listener, which it attaches to this same server on first request.
    // Returning without destroying lets that listener take over. Both branches
    // above are anchored regexes for exactly that reason — a loose match would
    // swallow Next's HMR socket.
  });

  server.listen(port, hostname, () => {
    moduleLogger.info('Quilltap server listening', { port, hostname, dev });
  });
}

main().catch((err) => {
  moduleLogger.error('Server failed to start', {}, err as Error);
  // Whatever start-up opened (the databases, the instance lock) closes first.
  tearDownAndExit('server failed to start');
});
