/**
 * The development server: creates Vite's dev server (`vite.config.mts`) and
 * imports `server/main.ts` through its module runner, once, in this process
 * (docs/developer/features/v5-0-server.md §5.7). `npm run dev` runs it
 * through `server/dev-supervisor.ts`, which restarts it when one of the files
 * `server/dev-restart.ts` lists changes.
 *
 * **Plain Node, not tsx.** The supervisor runs `node server/dev.mts`: Node
 * strips the types itself (hence `.mts`, which it loads as an ES module), and
 * this file imports nothing but Node, Vite and types. Everything else comes
 * through the module runner. tsx must not be loaded in this process: its
 * `require` hook compiles an ES-module package it is asked to require into a
 * second, CommonJS copy, and the plugin loader `require`s the ES-module build
 * of `zod` so that plugins share the copy the server imported
 * (`lib/cli-core/plugins/load-module.ts`). With tsx here, a plugin would get
 * another one.
 *
 * What the contract asks of it, and where each is held:
 *
 * 1. **One process** serves the API, the pages and the WebSockets on one
 *    port: `server/main.ts`, loaded here.
 * 2. **Once per process**: `main.ts` (and with it the listener, the WebSocket
 *    server, the lifecycle handlers and start-up) is imported once below, both
 *    files claim themselves (`server/once.ts`), and the runner's hot reload is
 *    off (`vite.config.mts`), which is what would otherwise import it again.
 *    Every handle (databases, the instance lock, the job child, terminals,
 *    watchers) is held on `globalThis` through `processSingleton`, so a
 *    re-run module finds the one already open.
 * 3. **A save is served by the next request**: `main.ts` imports
 *    `server/app.ts` through the runner on each request, and Vite's watcher
 *    has marked what changed.
 * 4. **A restart** for the files `server/dev-restart.ts` lists: the
 *    supervisor's job.
 * 5. **The job child** runs its own copy of the code, from the TypeScript
 *    source through tsx (`jobChildEntry()` in
 *    `lib/background-jobs/host/processor-host.ts`). Below, a change to source
 *    it can load restarts it, once its jobs have finished.
 *
 * The `.env*` files are loaded first, by `server/load-env.ts` (the first module
 * the runner loads), before any `lib/` module reads the environment. Vite
 * itself reads none of them (`envDir: false`).
 */

import path from 'node:path';

import { createServer, isRunnableDevEnvironment, type ViteDevServer } from 'vite';
import type { ModuleRunner } from 'vite/module-runner';

const ROOT = process.cwd();

/**
 * TypeScript under the roots the job child loads from. A change here is
 * gathered, then `server/dev-job-child-source.ts` decides which of the
 * gathered files can reach the child.
 */
const CHILD_ROOT_SOURCE = /^(?:lib|migrations)\/.+\.tsx?$/;

/** How long to gather saves before restarting the job child once for all of them. */
const JOB_CHILD_RESTART_DEBOUNCE_MS = 500;

type DevLogger = {
  debug: (message: string, context?: Record<string, unknown>) => void;
  info: (message: string, context?: Record<string, unknown>) => void;
  error: (message: string, context?: Record<string, unknown>, error?: Error) => void;
};

/**
 * Restart the job child when Vite's watcher sees a change to source it may
 * have loaded. The child is a separate process that imported its own copy of
 * `lib/` when it was forked; the runner's reload does not reach it. Which
 * files count is `jobChildMayLoad` (`server/dev-job-child-source.ts`, imported
 * afresh for each batch); the restart itself waits for the child's jobs to
 * finish and costs none of them an attempt (`restartJobChildForCodeChange`).
 */
function restartJobChildOnSourceChange(vite: ViteDevServer, runner: ModuleRunner, log: DevLogger): void {
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;

  const flush = (): void => {
    timer = null;
    const changed = [...pending];
    pending = new Set();
    runner
      .import<typeof import('./dev-job-child-source')>('/server/dev-job-child-source.ts')
      .then(async ({ jobChildMayLoad }) => {
        const files = changed.filter(jobChildMayLoad);
        if (files.length === 0) {
          log.debug('Changed source is nothing the background-job child loads; not restarting it', { files: changed });
          return;
        }
        const host = await runner.import<typeof import('../lib/background-jobs/host/processor-host')>(
          '/lib/background-jobs/host/processor-host.ts',
        );
        await host.restartJobChildForCodeChange(files.join(', '));
      })
      .catch((error: unknown) => {
        log.error('Could not restart the background-job child after a code change', { files: changed }, error as Error);
      });
  };

  const onChange = (file: string): void => {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (!CHILD_ROOT_SOURCE.test(rel)) return;
    log.debug('Server source changed', { file: rel });
    pending.add(rel);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, JOB_CHILD_RESTART_DEBOUNCE_MS);
  };

  vite.watcher.on('change', onChange);
  vite.watcher.on('add', onChange);
  vite.watcher.on('unlink', onChange);
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  const vite = await createServer({
    configFile: path.join(ROOT, 'vite.config.mts'),
    mode: 'development',
  });
  const environment = vite.environments.server;
  if (!environment || !isRunnableDevEnvironment(environment)) {
    throw new Error('vite.config.mts has no runnable `server` environment');
  }
  const runner = environment.runner;

  // The .env files, before anything in lib/ reads process.env; then claim this
  // process, so a second evaluation of this file could not serve twice.
  await runner.import('/server/load-env.ts');
  const { claimOncePerProcess } = await runner.import<typeof import('./once')>('/server/once.ts');
  claimOncePerProcess('server/dev.mts');

  const { logger } = await runner.import<typeof import('../lib/logger')>('/lib/logger.ts');
  const log: DevLogger = logger.child({ module: 'server-dev' });
  log.debug('Vite dev server created', { ms: Math.round(performance.now() - startedAt) });

  restartJobChildOnSourceChange(vite, runner, log);

  await runner.import('/server/main.ts');
  log.debug('server/main.ts imported through the module runner', {
    ms: Math.round(performance.now() - startedAt),
  });
}

main().catch((error: unknown) => {
  console.error('[quilltap] The development server failed to start:', error);
  process.exit(1);
});
