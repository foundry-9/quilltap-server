/**
 * The job child's plugin-readiness gate (bug 243).
 *
 * The child loads the plugin/provider registry asynchronously at start-up,
 * but the parent forks it lazily on the first job and sends that job at once.
 * A handler that reached `providerRegistry` before the load finished threw
 * "Provider '…' not found in registry". Memory embeds retried and recovered;
 * help-doc sections catch per-section failures and were skipped, so on a
 * BUILTIN instance — whose first jobs at boot are the help-doc sync — help
 * search kept no vectors.
 *
 * `startPluginInitialization` begins the load once; `whenPluginsReady`
 * resolves when it has settled (success or failure — a failed load is logged
 * by the caller and handlers then fail as they always did), or after
 * {@link PLUGIN_READY_TIMEOUT_MS}, so a hung load cannot stall the queue. The
 * timeout is latched: after it fires once, no later job waits.
 *
 * @module background-jobs/child/plugin-readiness
 */

import { logger } from '@/lib/logger';

const log = logger.child({ module: 'jobs:child:plugin-readiness' });

/** Longest a job waits for the plugin load before running anyway. */
export const PLUGIN_READY_TIMEOUT_MS = 60_000;

let settled: Promise<void> | null = null;
let done = false;
/** The timeout latch fired: no job waits for a load again. */
let latched = false;
/** Counts reloads, so only the latest one marks the gate open. */
let loadGeneration = 0;

/**
 * Start the plugin load (idempotent: a second call returns the first load).
 * The returned promise never rejects.
 */
export function startPluginInitialization(init: () => Promise<unknown>): Promise<void> {
  if (!settled) {
    const generation = loadGeneration;
    settled = (async () => {
      try {
        await init();
      } catch {
        // The caller logs its own failure; readiness only tracks settling.
      } finally {
        // A reload queued behind this load keeps the gate shut until it ends.
        if (generation === loadGeneration) done = true;
      }
    })();
  }
  return settled;
}

/**
 * Reload the plugins (the parent's `plugins-changed`) behind the same gate:
 * the reload starts once any load in progress has settled, and jobs that
 * arrive meanwhile wait for it as they wait for the first load. After the
 * timeout latch has fired, the reload runs at once and no job waits for it.
 * The returned promise never rejects.
 */
export function reloadPluginsBehindGate(reload: () => Promise<unknown>): Promise<void> {
  const previous = settled && !latched ? settled : Promise.resolve();
  const generation = ++loadGeneration;
  const current: Promise<void> = (async () => {
    await previous;
    try {
      await reload();
    } catch {
      // The caller logs its own failure; readiness only tracks settling.
    } finally {
      // A later reload queued behind this one owns `done` now.
      if (generation === loadGeneration) done = true;
    }
  })();
  settled = current;
  done = latched;
  log.debug('Plugin reload queued behind the readiness gate', { jobsWait: !latched });
  return current;
}

/**
 * Resolve once the plugin load has settled, or after `timeoutMs`. Resolves at
 * once when no load was started (nothing to wait for) or it already settled.
 */
export async function whenPluginsReady(timeoutMs: number = PLUGIN_READY_TIMEOUT_MS): Promise<void> {
  if (!settled || done) return;
  log.debug('Job waiting for the plugin registry to load');
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const outcome = await Promise.race([settled.then(() => 'ready' as const), timedOut]);
  if (timer) clearTimeout(timer);
  if (outcome === 'timeout') {
    // Latch: once one job has waited the full budget, later jobs do not wait
    // again — a hung load must cost one delay, not one per job.
    done = true;
    latched = true;
    log.warn('Plugin registry still loading; running the job anyway, and not waiting for it again', { timeoutMs });
  } else {
    log.debug('Plugin registry loaded; running the job');
  }
}

/** Test seam: forget any load. */
export function resetPluginReadinessForTests(): void {
  settled = null;
  done = false;
  latched = false;
  loadGeneration = 0;
}
