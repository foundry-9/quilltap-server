/**
 * The order the server starts in, as one function over its steps, so a test
 * can hold it without a real build or a real listener.
 *
 * 1. **The port is proved free** (`provePortFree`, `server/listener.ts`). A
 *    taken port, or a `PORT` that is no port, ends the start here: start-up
 *    claims background jobs, and a server that then could not listen would
 *    have cut them off.
 * 2. **The pages are prepared** (`preparePages`, `server/http/pages.ts`).
 * 3. **Start-up runs** (`runServerStartup()`, `lib/startup/run-phases.ts`).
 *    It resolves when the phase table finished, halted (a locked instance at
 *    the passphrase prompt, the version guard) or failed with the server left
 *    up to show the startup screen. A start-up that must not serve never
 *    resolves: a failed migration or database encryption exits the process
 *    from inside its phase (`lib/startup/exit-after-failed-startup.ts`), and
 *    a `'propagate'` phase's throw rejects, which `server/main.ts` turns into
 *    a teardown and exit 1.
 * 4. **The WebSocket upgrade paths are claimed.**
 * 5. **The listener opens.**
 *
 * So no request arrives while start-up runs (v5-0-server.md §5.6, §9 V4).
 * The unlock route runs start-up again after a locked start, with the
 * listener already open.
 *
 * The lifecycle handlers, the bind address and the shutdown drain come before
 * this, in `server/main.ts`.
 */

import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-start' });

/** What `startServer` calls, in its order. */
export interface ServerStartSteps {
  /** Reject when the port cannot be listened on. */
  provePortFree: () => Promise<void>;
  /** Make the Angular app ready to serve. */
  preparePages: () => Promise<void>;
  /** Run the server's start-up phase table; its resolved value is logged. */
  runStartup: () => Promise<unknown>;
  /** Claim the WebSocket upgrade paths on the listener. */
  attachUpgrades: () => void;
  /** Open the listener; rejects when the port was taken meanwhile. */
  listen: () => Promise<void>;
}

/**
 * Prove the port free, prepare the pages, run start-up, claim the upgrades,
 * listen: in that order, each after the one before has finished. A step that rejects stops the sequence,
 * and the listener never opens.
 */
export async function startServer(steps: ServerStartSteps): Promise<void> {
  log.debug('Checking that the port is free');
  await steps.provePortFree();

  log.debug('Preparing the pages');
  await steps.preparePages();

  log.debug('Running start-up before the listener opens');
  const outcome = await steps.runStartup();
  log.debug('Start-up returned; opening the listener', { outcome });

  steps.attachUpgrades();
  await steps.listen();
}
