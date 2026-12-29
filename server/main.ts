/**
 * The server's composition root: the lifecycle handlers, the bind address,
 * the listener, the shutdown drain, start-up and the two WebSocket upgrade
 * paths.
 *
 * Every HTTP request goes through the Node bridge (`server/http/node-bridge.ts`)
 * to `handleRequest` (`server/app.ts`): the origin gate, then our router for
 * `/api/**` and the Angular app (`server/http/pages.ts`) for everything
 * else, then the security headers and compression. Start-up
 * (`runServerStartup()`, `lib/startup/run-phases.ts`) runs after the port has
 * been proved free and the pages are prepared, and before the listener opens,
 * in the order `server/start.ts` holds; the unlock route runs it again after a
 * locked start. The listener's own parts are in `server/listener.ts`.
 *
 * **Evaluated once per process.** In development `server/dev.mts` imports this
 * file through Vite's module runner, once; in production it is the bundle's
 * entry (`dist/server/main.mjs`, which the tarball's `server.js` imports). It
 * claims itself with `claimOncePerProcess`, so a second evaluation throws
 * rather than opening a second listener. What it imports statically (start-up,
 * the lifecycle) is the copy it started with for the life of the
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
import type { IncomingMessage } from 'node:http';
import { WebSocketServer } from 'ws';
import type { Duplex } from 'node:stream';
import { logger } from '../lib/logger';
// The turn manager's warnings go to the server's log, whatever is loaded first.
import '../lib/chat/turn-manager/server-logger';
import {
  installProcessLifecycleHandlers,
  registerShutdownDrain,
  shutDownGracefully,
  tearDownAndExit,
} from '../lib/process-lifecycle';

import { resolveBindAddress } from '../lib/net/bind-address';
import { raiseConnectAttemptTimeout } from '../lib/net/connect-attempt-timeout';
import { resolveListeningPort } from '../lib/net/listening-port';
import { registerInstanceDiskRoots } from '../lib/paths/disk-roots';
import { provideServerHandlers } from '../lib/background-jobs/handlers/registry';
// Loaded before any request: what it keeps is the async context of this moment.
import '../lib/process/clean-context';
import { runServerStartup } from '../lib/startup/run-phases';
import type { NodeRequestListener } from './app';
import type { PagesSource } from './http/pages';
import {
  createHttpServer,
  dispatchUpgrade,
  drainListener,
  ListenError,
  openListener,
  provePortFree,
  RelayedSockets,
  type ListenAddress,
} from './listener';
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
// NaN when PORT is not a port number: `listen` refuses it, so `provePortFree`
// ends the start and says why. `undefined` would listen on a random port.
const port = resolveListeningPort(process.env.PORT) ?? Number.NaN;
const listenAddress: ListenAddress = { port, hostname, portSetting: process.env.PORT };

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
/** The reload sockets relayed to the Angular dev server; none in production. */
const relayedSockets = new RelayedSockets();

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
  // anything starts so a signal during start-up is handled the same way.
  installProcessLifecycleHandlers();
  moduleLogger.debug('Env files loaded before lib/', { files: loadedEnvFiles });
  logBindAddress();
  raiseConnectAttemptTimeout();
  registerInstanceDiskRoots();
  // Asked for again by every job, so a saved handler is the one that runs next.
  provideServerHandlers(() => import('../lib/background-jobs/handlers/server-handlers'));

  // Every request: the bridge turns it into a `Request` for handleRequest,
  // whose pages handler answers non-API paths with the Angular app. What the
  // pages are served from exists only once they are prepared below; no request
  // arrives before `listen`, which comes after that and after start-up.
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

  const server = createHttpServer((req, res) => {
    listener(req, res).catch((err) => {
      moduleLogger.error('Request handler error', { url: req.url }, err as Error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal server error');
      }
    });
  });

  // In-flight requests and open sockets (server/listener.ts).
  registerShutdownDrain('http server', () => drainListener(server, wss, relayedSockets));

  // The Angular dev server or build (server/http/pages.ts), made ready before
  // start-up runs. `server/http/pages.ts` is reached dynamically, as
  // the request path is, so this file holds no copy of it.
  const preparePages = async (): Promise<void> => {
    pagesSource = await (await import('./http/pages')).preparePages({ dev });
  };

  // Claim the two WebSocket paths; every other upgrade goes to the pages.
  const attachUpgrades = (): void => {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = req.url ?? '';
      // Terminal WebSocket: /api/v1/terminals/[id]/stream
      if (/^\/api\/v1\/terminals\/[^/]+\/stream(\?|$)/.test(url)) {
        dispatchUpgrade(wss, 'Terminal', req, socket, head, () =>
          import('../lib/terminal/ws').then((m) => m.handleTerminalUpgrade),
        );
        return;
      }
      // Realtime invalidation WebSocket: /api/v1/system/realtime/stream
      if (/^\/api\/v1\/system\/realtime\/stream(\?|$)/.test(url)) {
        dispatchUpgrade(wss, 'Realtime', req, socket, head, () =>
          import('../lib/realtime/ws').then((m) => m.handleRealtimeUpgrade),
        );
        return;
      }
      // Any other: the Angular dev server's reload socket is relayed in
      // development, and anything else is refused.
      socket.on('error', (err: Error) => {
        moduleLogger.debug('Page WS upgrade socket error', { url, error: err.message });
      });
      relayedSockets.add(socket);
      import('./http/pages')
        .then((m) => m.handlePageUpgrade(pagesSource, req, socket, head))
        .catch((err) => {
          moduleLogger.error('Failed to load the page WS upgrade handler', { url }, err as Error);
          socket.destroy();
        });
    });
  };

  // Prove the port free, prepare the pages, run start-up, claim the upgrades,
  // listen: server/start.ts. A start-up that must not serve exits from inside
  // its phase or rejects here, and the listener never opens.
  await startServer({
    provePortFree: () => provePortFree(listenAddress),
    preparePages,
    runStartup: runServerStartup,
    attachUpgrades,
    listen: async () => {
      await openListener(server, listenAddress);
      moduleLogger.info('Quilltap server listening', { port, hostname, dev });
    },
  });
}

main().catch((err) => {
  if (err instanceof ListenError) {
    // Nothing is wrong with this process, so it leaves the graceful way: the
    // jobs start-up claimed go back to the queue. The sentence goes to the
    // terminal as it is, whatever the log is written to.
    process.stderr.write(`${err.message}\n`);
    moduleLogger.error('The server could not listen', { port, hostname, code: err.code });
    void shutDownGracefully('the server could not listen', { exitCode: 1 });
    return;
  }
  moduleLogger.error('Server failed to start', {}, err as Error);
  // Whatever start-up opened (the databases, the instance lock) closes first.
  tearDownAndExit('server failed to start');
});
