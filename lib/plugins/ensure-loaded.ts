/**
 * Lazy plugin-load guard for callers that use plugin-backed providers (#1462).
 *
 * Keeps the import of `lib/plugins/loader` dynamic to avoid circular
 * dependencies between provider callers, registries, and the loader.
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { processSingleton } from '@/lib/utils/process-singleton';

const ensureLogger = logger.child({ module: 'plugins-ensure-loaded' });

const warnState = processSingleton('plugins.ensure-loaded.warn-state', () => ({
  lastFailedWarnAt: -Infinity,
}));

/**
 * How long a caller waits for a load before it goes on without one: the same
 * limit the job child's readiness gate uses, so a load that hangs cannot hold
 * every chat request and job that needs a provider.
 */
export const ENSURE_PLUGINS_LOADED_TIMEOUT_MS = 60_000;

/**
 * Ensure the plugin system has completed a full load.
 *
 * If `isPluginSystemInitialized()` is already true, returns immediately.
 * Otherwise awaits `initializePlugins()` (which shares one in-flight load
 * across concurrent callers and enforces `PLUGIN_CHOICES_RETRY_MS` after a
 * failed load). Never throws when the load fails: the caller's own missing-
 * provider error is the right one to report. Waits at most
 * `ENSURE_PLUGINS_LOADED_TIMEOUT_MS`; the load itself goes on.
 */
export async function ensurePluginsLoaded(): Promise<void> {
  const { isPluginSystemInitialized, initializePlugins, PLUGIN_CHOICES_RETRY_MS } = await import('@/lib/plugins/loader');
  if (isPluginSystemInitialized()) return;

  const logFailed = (message: string, meta: Record<string, unknown>): void => {
    const now = Date.now();
    if (now < warnState.lastFailedWarnAt || now - warnState.lastFailedWarnAt >= PLUGIN_CHOICES_RETRY_MS) {
      warnState.lastFailedWarnAt = now;
      ensureLogger.warn(message, meta);
    } else {
      ensureLogger.debug(message, meta);
    }
  };

  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ENSURE_PLUGINS_LOADED_TIMEOUT_MS);
      timer.unref?.();
    });
    const outcome = await Promise.race([initializePlugins(), timedOut]).finally(() => clearTimeout(timer));
    if (outcome === 'timeout') {
      ensureLogger.warn('Plugin load did not finish in time; going on without waiting for it', {
        timeoutMs: ENSURE_PLUGINS_LOADED_TIMEOUT_MS,
      });
      return;
    }
    if (outcome.kind === 'failed') {
      logFailed('Plugin load ended as failed while ensuring plugins are loaded', {
        kind: outcome.kind,
      });
    } else {
      ensureLogger.debug('Ensured plugins are loaded', { kind: outcome.kind });
    }
  } catch (error) {
    logFailed('Unexpected error while ensuring plugins are loaded', {
      kind: 'failed',
      error: getErrorMessage(error),
    });
  }
}
