/**
 * Lazy plugin-load guard for callers that use plugin-backed providers (#1462).
 *
 * Keeps the import of `lib/plugins/loader` dynamic to avoid circular
 * dependencies between provider callers, registries, and the loader.
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

const ensureLogger = logger.child({ module: 'plugins-ensure-loaded' });

/**
 * Ensure the plugin system has completed a full load.
 *
 * If `isPluginSystemInitialized()` is already true, returns immediately.
 * Otherwise awaits `initializePlugins()` (which shares one in-flight load
 * across concurrent callers and enforces `PLUGIN_CHOICES_RETRY_MS` after a
 * failed load). Never throws when the load fails: the caller's own missing-
 * provider error is the right one to report.
 */
export async function ensurePluginsLoaded(): Promise<void> {
  const { isPluginSystemInitialized, initializePlugins } = await import('@/lib/plugins/loader');
  if (isPluginSystemInitialized()) return;

  try {
    const outcome = await initializePlugins();
    if (outcome.kind === 'failed') {
      ensureLogger.warn('Plugin load ended as failed while ensuring plugins are loaded', {
        kind: outcome.kind,
      });
    } else {
      ensureLogger.debug('Ensured plugins are loaded', { kind: outcome.kind });
    }
  } catch (error) {
    ensureLogger.warn('Unexpected error while ensuring plugins are loaded', {
      kind: 'failed',
      error: getErrorMessage(error),
    });
  }
}
