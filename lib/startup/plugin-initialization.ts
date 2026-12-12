/**
 * Server-side plugin start-up.
 *
 * The plugin load itself is `lib/plugins/loader.ts`; this module is the
 * start-up phases' and routes' door to it, and wires the one part the loader
 * (a domain module) cannot reach: after every reload in the Next.js process,
 * the background-job child is told the plugins changed, so it reloads its own
 * registries behind its readiness gate.
 *
 * TypeScript plugins must be pre-built before the app starts
 * (run `npm run build:plugins` to build all plugins).
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { setPluginReloadListener } from '@/lib/plugins/loader';
import { isJobChild } from '@/lib/process/runtime';

export {
  initializePlugins,
  isPluginSystemInitialized,
  resetPluginSystem,
  getPluginSystemState,
  type PluginInitializationResult,
} from '@/lib/plugins/loader';

/**
 * Tell the background-job child that the plugins changed, so it reloads its
 * own registries. Parent only; does nothing when no child is running (a child
 * forked later loads the current plugins at its start).
 */
async function notifyJobChildPluginsChanged(): Promise<void> {
  if (isJobChild()) return;
  try {
    const { sendToChild } = await import('@/lib/background-jobs/host/processor-host');
    const sent = sendToChild({ type: 'plugins-changed' });
    logger.debug('Told the job child the plugins changed', { context: 'notifyJobChildPluginsChanged', sent });
  } catch (error) {
    logger.warn('Could not tell the job child the plugins changed', {
      context: 'notifyJobChildPluginsChanged',
      error: getErrorMessage(error),
    });
  }
}

setPluginReloadListener('job-child', notifyJobChildPluginsChanged);
