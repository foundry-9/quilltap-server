/**
 * The plugin system's operator endpoints, served by `/api/v1/system/plugins`
 * (`?action=state` / `upgrades` on GET, `initialize` / `mark-upgrades-notified`
 * on POST).
 *
 * @module api/v1/system/plugins/handlers
 */

import { initializePlugins } from '@/lib/startup/plugin-initialization';
import { startupState } from '@/lib/startup/startup-state';
import { logger } from '@/lib/logger';
import { serverError, successResponse } from '@/lib/api/responses';
import { withoutDiskPaths } from '@/lib/public-error-text';

/** A plugin's failure as an answer tells it: the reason, not where the plugin lies on disk. The log has the whole error. */
function told<E extends { error: string }>(errors: readonly E[]): E[] {
  return errors.map((e) => ({ ...e, error: withoutDiskPaths(e.error) }));
}

/**
 * POST /api/v1/system/plugins?action=initialize
 *
 * Initializes the plugin system by scanning and loading all plugins.
 * This endpoint is idempotent - multiple calls are safe.
 */
export async function handleInitializePlugins() {
  try {
    const result = await initializePlugins();
    const ok = result.kind === 'loaded' || (result.kind === 'themesOnly' && result.errors.length === 0);

    if (!ok) {
      logger.error('[System Plugins v1] Plugin initialization failed', {
        kind: result.kind,
        errors: result.errors,
      });
      return serverError('Plugin initialization failed');
    }

    // Log warnings if any
    if (result.warnings.length > 0) {
      logger.warn('[System Plugins v1] Plugin initialization completed with warnings', {
        warnings: result.warnings,
      });
    }

    return successResponse({
      success: true,
      kind: result.kind,
      result: { ...result, success: ok, errors: told(result.errors) },
    });
  } catch (error) {
    logger.error('[System Plugins v1] Error in plugin initialization endpoint', { error });
    return serverError('Internal server error');
  }
}

/**
 * GET /api/v1/system/plugins?action=state
 *
 * Returns the current plugin initialization status without triggering initialization.
 */
export async function handlePluginSystemState() {
  try {
    const { getPluginSystemState } = await import('@/lib/startup/plugin-initialization');
    const state = getPluginSystemState();

    return successResponse({
      success: true,
      state: { ...state, registry: { ...state.registry, errors: told(state.registry.errors) } },
    });
  } catch (error) {
    logger.error('[System Plugins v1] Error getting plugin system state', { error });
    return serverError('Failed to get plugin system state');
  }
}

/**
 * GET /api/v1/system/plugins?action=upgrades
 *
 * Returns what the startup plugin update check found: `check` is
 * `{ checkedAt, available, needsNewerQuilltap }`, or null before it has
 * finished (or when no npm-installed plugin needed checking). `pending` is
 * true while the check is still running; `notify` is true when there are
 * installable updates the client has not yet been told about. Nothing here
 * installs anything.
 */
export async function handlePluginUpgrades() {
  try {
    // Check if server is ready
    if (!startupState.isReady()) {
      return successResponse({
        success: true,
        ready: false,
        pending: false,
        notify: false,
        check: null,
        message: 'Server startup not complete',
      });
    }

    const check = startupState.getPluginUpdateCheck();
    const pending = startupState.isPluginUpdateCheckPending();
    const notify = startupState.hasUnnotifiedPluginUpdates();

    logger.debug('[Plugin Upgrades v1] Returning the startup update check', {
      context: 'api.v1.system.plugins.upgrades.GET',
      pending,
      notify,
      checkedAt: check?.checkedAt ?? null,
      available: check?.available.length ?? 0,
      needsNewerQuilltap: check?.needsNewerQuilltap.length ?? 0,
    });

    return successResponse({
      success: true,
      ready: true,
      pending,
      notify,
      check,
    });
  } catch (error) {
    logger.error(
      '[Plugin Upgrades v1] Error getting the plugin update check',
      { context: 'api.v1.system.plugins.upgrades.GET' },
      error instanceof Error ? error : new Error(String(error))
    );
    return serverError('Failed to get the plugin update check');
  }
}

/**
 * POST /api/v1/system/plugins?action=mark-upgrades-notified
 *
 * Marks the update notice as shown by the client, so a refresh does not
 * repeat it.
 */
export async function handleMarkUpgradesNotified() {
  try {
    startupState.markUpgradesNotified();

    logger.info('[Plugin Upgrades v1] Upgrades marked as notified', {
      context: 'api.v1.system.plugins.upgrades.POST',
    });

    return successResponse({
      success: true,
      message: 'Upgrades marked as notified',
    });
  } catch (error) {
    logger.error(
      '[Plugin Upgrades v1] Error marking upgrades as notified',
      { context: 'api.v1.system.plugins.upgrades.POST' },
      error instanceof Error ? error : new Error(String(error))
    );
    return serverError('Failed to mark upgrades as notified');
  }
}
