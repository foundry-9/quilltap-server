/**
 * Plugin enablement: the operator's saved on/off choice for each plugin.
 *
 * A plugin's manifest gives its default (`enabledByDefault`). The switch in
 * Settings > Plugins overrides it, and the override is stored in
 * `plugin_configs.enabled` — the column backup, restore and `.qtap` import
 * already carry. A null there means "no choice made; use the manifest".
 *
 * The only reader of that choice is `applyStoredPluginEnablement`, at plugin
 * load, through a read that throws on failure. It is written through
 * `persistPluginEnablement`, from the toggle route, from a `.qtap` import
 * that switches a plugin off, and from backup restore
 * (`lib/backup/restore/restore.ts`, which restores the backup's value, on or
 * off, then reloads the plugins once; #609). Before these existed the switch only changed the in-memory registry
 * and reset on every restart (issue #369).
 *
 * The choices are read only from an unlocked, migrated database:
 * `canReadStoredPluginEnablement` is false while a passphrase-protected
 * instance is locked (the database has no key yet) and while this process's
 * start-up has not run its database migrations (after an unlock, start-up runs
 * again while the server answers requests). The loader loads no plugin module
 * until it can read them, and none when the read fails: such a load fills
 * only the theme registry, and a later load reads the choices.
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import type { LoadedPlugin } from './manifest-loader';

const logger = createServiceLogger('PluginEnablement');

/** Read the saved choices: plugin name → enabled. Throws when the read fails. */
async function readStoredChoices(): Promise<Map<string, boolean>> {
  const choices = await getRepositories().pluginConfigs.findEnablementChoicesOrThrow();
  return new Map(
    choices
      .filter((c) => typeof c.enabled === 'boolean')
      .map((c) => [c.pluginName, c.enabled]),
  );
}

/**
 * Whether the saved on/off choices can be read now: false while the instance
 * is locked (a passphrase not yet given) and while this process's start-up
 * has not run its database migrations. The loader loads plugin modules only
 * when this is true.
 */
export function canReadStoredPluginEnablement(): boolean {
  return !startupState.isLockedMode() && !startupState.areStartupMigrationsPending();
}

/**
 * Overlay the saved on/off choices onto freshly scanned plugins, in place.
 * A plugin with no saved choice keeps its manifest default. The loader calls
 * this only when {@link canReadStoredPluginEnablement} is true.
 *
 * @returns how many plugins had their default overridden
 * @throws when the saved choices cannot be read; the plugins are left as they
 *   were, and the loader loads no plugin module
 */
export async function applyStoredPluginEnablement(plugins: LoadedPlugin[]): Promise<number> {
  let stored: Map<string, boolean>;
  try {
    stored = await readStoredChoices();
  } catch (error) {
    logger.warn('Could not read the saved plugin on/off choices', { error: getErrorMessage(error) });
    throw error;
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
 * config values are left as they are. The caller reloads the plugins
 * (`reloadPlugins()`) for the choice to take effect at once.
 */
export async function persistPluginEnablement(
  pluginName: string,
  enabled: boolean,
): Promise<void> {
  await getRepositories().pluginConfigs.upsertForPlugin(pluginName, {}, enabled);
  logger.debug('Saved plugin on/off choice', { pluginName, enabled });
}
