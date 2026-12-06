/**
 * Plugin enablement: the operator's saved on/off choice for each plugin.
 *
 * A plugin's manifest gives its default (`enabledByDefault`). The switch in
 * Settings > Plugins overrides it, and the override is stored in
 * `plugin_configs.enabled` — the column backup, restore and `.qtap` import
 * already carry. A null there means "no choice made; use the manifest".
 *
 * The only readers and the only writer of that choice:
 * `applyStoredPluginEnablement` at plugin load, `settleDeferredPluginEnablement`
 * once a locked instance is unlocked, and `persistPluginEnablement` from the
 * toggle route. Before these existed the switch only changed the in-memory
 * registry and reset on every restart (issue #369).
 *
 * A passphrase-protected instance can load its plugins before it is unlocked:
 * the unlock page's own theme requests start the plugin system. The choices
 * cannot be read then (the database has no key yet), so the load keeps the
 * manifest defaults and records that the choices are owed; the next
 * `initializePlugins()` after the unlock — the instrumentation's — settles
 * them onto the live registry.
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';
import { startupState } from '@/lib/startup/startup-state';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { LoadedPlugin } from './manifest-loader';

const logger = createServiceLogger('PluginEnablement');

/** Whether a load ran while locked and still owes the saved choices. */
const deferred = processSingleton('plugins.enablement.deferred', () => ({ owed: false }));

/** Read the saved choices: plugin name → enabled. Throws when the read fails. */
async function readStoredChoices(): Promise<Map<string, boolean>> {
  const configs = await getRepositories().pluginConfigs.findByUserId(SINGLE_USER_ID);
  return new Map(
    configs
      .filter((c): c is typeof c & { enabled: boolean } => typeof c.enabled === 'boolean')
      .map((c) => [c.pluginName, c.enabled]),
  );
}

/**
 * Overlay the saved on/off choices onto freshly scanned plugins, in place.
 * A plugin with no saved choice keeps its manifest default. A read failure
 * (no database yet, a locked instance) leaves every plugin on its default
 * rather than failing plugin load.
 *
 * @returns how many plugins had their default overridden
 */
export async function applyStoredPluginEnablement(plugins: LoadedPlugin[]): Promise<number> {
  // A locked instance has no database key: a read now would fail (and the
  // repository reports a failed read as an empty list), so the defaults would
  // silently stand for the life of the process. Defer until the unlock.
  if (startupState.isLockedMode()) {
    deferred.owed = true;
    logger.debug('Instance is locked; saved plugin on/off choices deferred until unlock', {
      plugins: plugins.length,
    });
    return 0;
  }

  let stored: Map<string, boolean>;
  try {
    stored = await readStoredChoices();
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
 * Apply the saved on/off choices that a load made while locked could not
 * read, to the live registry (`setEnabled(name, enabled)` — the registry's
 * enable/disable). Does nothing when nothing is owed or the instance is still
 * locked; a failed read leaves the choices owed for the next call.
 *
 * @returns how many plugins were switched
 */
export async function settleDeferredPluginEnablement(
  setEnabled: (pluginName: string, enabled: boolean) => boolean,
  currentlyEnabled: (pluginName: string) => boolean | undefined,
): Promise<number> {
  if (!deferred.owed || startupState.isLockedMode()) return 0;

  let stored: Map<string, boolean>;
  try {
    stored = await readStoredChoices();
  } catch (error) {
    logger.warn('Could not read saved plugin on/off choices after unlock; will retry', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
  deferred.owed = false;

  let switched = 0;
  for (const [pluginName, enabled] of stored) {
    const current = currentlyEnabled(pluginName);
    if (current === undefined || current === enabled) continue;
    if (setEnabled(pluginName, enabled)) switched++;
  }
  logger.info('Deferred plugin on/off choices applied after unlock', { saved: stored.size, switched });
  return switched;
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
