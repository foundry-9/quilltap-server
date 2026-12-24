/**
 * The server's composition root: the lifecycle handlers, the bind address,
 * the listener, the shutdown drain, start-up and the two WebSocket upgrade
 * paths.
 *
 * Every HTTP request goes through the Node bridge (`server/http/node-bridge.ts`)
 * to `handleRequest` (`server/app.ts`): the origin gate, then our router for
 * `/api/**` and the UI's pages (`server/http/pages.ts`) for everything
 * else, then the security headers and compression. Start-up
 * (`runServerStartup()`, `lib/startup/run-phases.ts`) runs after Next has
 * prepared and before the listener opens, in the order `server/start.ts`
 * holds; the unlock route runs it again after a locked start.
 *
 * **Evaluated once per process.** In development `server/dev.mts` imports this
 * file through Vite's module runner, once; in production it is the bundle's
 * entry (`dist/server/main.mjs`, which the tarball's `server.js` imports). It
 * claims itself with `claimOncePerProcess`, so a second evaluation throws
 * rather than opening a second listener. What it imports statically (start-up,
 * the lifecycle, Next) is the copy it started with for the life of the
 * process; a change to one of the files `server/dev-restart.ts` lists restarts
 * the development process instead.
 *
 * **The request path is reached through {@link loadApp} only**, a dynamic
 * import of `server/app.ts` made for every request. Under the runner that
 * import asks Vite each time whether `app.ts` or anything it imports changed
 * on disk, and re-runs what did, so the next request is served by the new
 * code; in the bundle it is an ordinary import that Node answers from its
 * cache. The two WebSocket handlers are reached the same way, on each
 * upgrade.
 */

// First, before anything imports lib/: the .env files (server/load-env.ts).
import { loadedEnvFiles } from './load-env';
import { createServer, type IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Duplex } from 'node:stream';
import { logger } from '../lib/logger';
// The turn manager's warnings go to the server's log, whatever is loaded first.
import '../lib/chat/turn-manager/server-logger';
import {
  installProcessLifecycleHandlers,
  registerShutdownDrain,
  tearDownAndExit,
} from '../lib/process-lifecycle';

import { resolveBindAddress } from '../lib/net/bind-address';
import { raiseConnectAttemptTimeout } from '../lib/net/connect-attempt-timeout';
import { registerInstanceDiskRoots } from '../lib/paths/disk-roots';
import { runServerStartup } from '../lib/startup/run-phases';
import type { NodeRequestListener } from './app';
import { prepareStandaloneNextConfig } from './http/next-standalone';
import type { NextRequestHandler, PagesSource } from './http/pages';
import { claimOncePerProcess } from './once';
import { startServer } from './start';

claimOncePerProcess('server/main.ts');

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

/**
 * `server/app.ts`, imported again for every request: the one way this file
 * reaches the request path (see the file comment).
 */
function loadApp(): Promise<typeof import('./app')> {
  return import('./app');
}

/**
 * The bridge listener each copy of `server/app.ts` makes, kept per copy: one
 * for the life of the process in production, a new one after `app.ts` or
 * something it imports changes in development.
 */
const listeners = new WeakMap<object, NodeRequestListener>();

async function main(): Promise<void> {
  // Stop signals and fatal errors go through one ordered shutdown: drain (this
  // server's in-flight requests, the job child's in-flight jobs), then close
  // the databases and release the instance lock, then exit. Installed before
  // Next starts so a signal during start-up is handled the same way.
  installProcessLifecycleHandlers();
  moduleLogger.debug('Env files loaded before lib/', { files: loadedEnvFiles });
  logBindAddress();
  raiseConnectAttemptTimeout();
  registerInstanceDiskRoots();

  // Every request: the bridge turns it into a `Request` for handleRequest,
  // whose pages handler hands non-API paths to the UI QUILLTAP_UI names (the
  // Angular app, unless it says `react`: then Next, on the Node response). What the pages are served
  // from exists only once the UI is prepared below; no request arrives
  // before `listen`, which comes after it and after start-up.
  let pagesSource: PagesSource | null = null;
  const listener: NodeRequestListener = async (req, res) => {
    const appModule = await loadApp();
    let appListener = listeners.get(appModule);
    if (!appListener) {
      appListener = appModule.createServerRequestListener(() => pagesSource);
      listeners.set(appModule, appListener);
    }
    await appListener(req, res);
  };

  // Create the HTTP server first so we can hand it to Next; this lets Next
  // attach its own upgrade listener (HMR, dev RSC) at prepare time rather
  // than lazily on the first request.
  const server = createServer((req, res) => {
    listener(req, res).catch((err) => {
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

  // QUILLTAP_UI chooses what answers the pages, once, here. `react`: Next,
  // created now and prepared by start-up's first step. `angular`: the Angular
  // dev server or build (server/http/pages.ts), made ready at that same step;
  // Next is never loaded. `server/http/pages.ts` is reached dynamically, as
  // the request path is, so this file holds no copy of it.
  const ui = (await import('./http/pages')).resolveUi(process.env.QUILLTAP_UI);
  let preparePages: () => Promise<void>;
  if (ui === 'react') {
    // In the standalone tree Next needs the configuration its build recorded.
    if (!dev) prepareStandaloneNextConfig(process.cwd());
    const { default: next } = await import('next');
    const app = next({ dev, hostname, port, httpServer: server });
    pagesSource = { ui, nextHandle: app.getRequestHandler() as NextRequestHandler };
    preparePages = () => app.prepare();
  } else {
    preparePages = async () => {
      pagesSource = await (await import('./http/pages')).prepareAngularPages({ dev });
    };
  }

  // Dispatch one upgrade to a lazily-loaded handler module.
  //
  // The handlers are imported on each upgrade, as `server/app.ts` is on each
  // request, so a development save reaches them too. The bus and the PTY
  // manager keep their state process-wide (`processSingleton` and
  // `globalThis`), so a socket opened through one copy of a handler still
  // hears what a route publishes through another. Never imported at start:
  // the terminal handler reaches the PTY manager and the repositories, which
  // nothing before start-up may load.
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

  // Claim the two WebSocket paths; every other upgrade is left to Next.
  const attachUpgrades = (): void => {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = req.url ?? '';
      // Terminal WebSocket: /api/v1/terminals/[id]/stream
      if (/^\/api\/v1\/terminals\/[^/]+\/stream(\?|$)/.test(url)) {
        dispatchUpgrade('Terminal', req, socket, head, () =>
          import('../lib/terminal/ws').then((m) => m.handleTerminalUpgrade),
        );
        return;
      }
      // Realtime invalidation WebSocket: /api/v1/system/realtime/stream
      if (/^\/api\/v1\/system\/realtime\/stream(\?|$)/.test(url)) {
        dispatchUpgrade('Realtime', req, socket, head, () =>
          import('../lib/realtime/ws').then((m) => m.handleRealtimeUpgrade),
        );
        return;
      }
      // Other upgrades (Next HMR, dev RSC, devtools) are handled by Next's own
      // upgrade listener, which it attaches to this same server on first request.
      // Returning without destroying lets that listener take over. Both branches
      // above are anchored regexes for exactly that reason — a loose match would
      // swallow Next's HMR socket.
      if (ui !== 'angular') return;
      // With the Angular app there is no Next: the Angular dev server's reload
      // socket is relayed in development, and anything else is refused.
      socket.on('error', (err: Error) => {
        moduleLogger.debug('Page WS upgrade socket error', { url, error: err.message });
      });
      import('./http/pages')
        .then((m) => m.handleAngularUpgrade(pagesSource, req, socket, head))
        .catch((err) => {
          moduleLogger.error('Failed to load the page WS upgrade handler', { url }, err as Error);
          socket.destroy();
        });
    });
  };

  // Prepare Next, run start-up, claim the upgrades, listen: server/start.ts.
  // A start-up that must not serve exits from inside its phase or rejects
  // here, and the listener never opens.
  await startServer({
    prepareNext: preparePages,
    runStartup: runServerStartup,
    attachUpgrades,
    listen: () => {
      server.listen(port, hostname, () => {
        moduleLogger.info('Quilltap server listening', { port, hostname, dev });
      });
    },
  });
}

main().catch((err) => {
  moduleLogger.error('Server failed to start', {}, err as Error);
  // Whatever start-up opened (the databases, the instance lock) closes first.
  tearDownAndExit('server failed to start');
});
