/**
 * Plugin enablement: the operator's saved on/off choice for each plugin.
 *
 * A plugin's manifest gives its default (`enabledByDefault`). The switch in
 * Settings > Plugins overrides it, and the override is stored in
 * `plugin_configs.enabled` — the column backup, restore and `.qtap` import
 * already carry. A null there means "no choice made; use the manifest".
 *
 * Two functions, the only reader and the only writer of that choice:
 * `applyStoredPluginEnablement` at plugin load, `persistPluginEnablement`
 * from the toggle route. Before these existed the switch only changed the
 * in-memory registry and reset on every restart (issue #369).
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';
import type { LoadedPlugin } from './manifest-loader';

const logger = createServiceLogger('PluginEnablement');

/**
 * Overlay the saved on/off choices onto freshly scanned plugins, in place.
 * A plugin with no saved choice keeps its manifest default. A read failure
 * (no database yet, a locked instance) leaves every plugin on its default
 * rather than failing plugin load.
 *
 * @returns how many plugins had their default overridden
 */
export async function applyStoredPluginEnablement(plugins: LoadedPlugin[]): Promise<number> {
  let stored: Map<string, boolean>;
  try {
    const configs = await getRepositories().pluginConfigs.findByUserId(SINGLE_USER_ID);
    stored = new Map(
      configs
        .filter((c): c is typeof c & { enabled: boolean } => typeof c.enabled === 'boolean')
        .map((c) => [c.pluginName, c.enabled]),
    );
  } catch (error) {
    logger.warn('Could not read saved plugin on/off choices; using manifest defaults', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }

  let overridden = 0;
  for (const plugin of plugins) {
    const choice = stored.get(plugin.manifest.name);
    if (choice === undefined || choice === plugin.enabled) continue;
    logger.debug('Applying saved plugin on/off choice over the manifest default', {
      plugin: plugin.manifest.name,
      manifestDefault: plugin.enabled,
      saved: choice,
    });
    plugin.enabled = choice;
    overridden++;
  }

  logger.debug('Saved plugin on/off choices applied', { saved: stored.size, overridden });
  return overridden;
}

/**
 * Save the operator's on/off choice for one plugin. The plugin's stored
 * config values are left as they are.
 */
export async function persistPluginEnablement(
  userId: string,
  pluginName: string,
  enabled: boolean,
): Promise<void> {
  await getRepositories().pluginConfigs.upsertForUserPlugin(userId, pluginName, {}, enabled);
  logger.debug('Saved plugin on/off choice', { pluginName, enabled });
}
