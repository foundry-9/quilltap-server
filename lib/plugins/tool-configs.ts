/**
 * Saved tool-plugin configuration, as the tool registry reads it.
 *
 * A tool plugin's configuration is saved under the plugin's manifest name
 * (`plugin_configs.pluginName`; Settings > Plugins > Configure, enablement,
 * backup, restore and import all use that name). The tool registry keys a
 * plugin by its `metadata.toolName`, which is not that name: the plugin kit's
 * `qtap-plugin-word-count` registers `word_count`, and a scoped package keeps
 * its scope. So the configuration is found through the registry's record of
 * which plugin owns each registry key (`getOwningPluginName`, filled by the
 * loader), never through a name rebuilt from a tool name (#578).
 *
 * This is the one reader for a tool call, a turn's tool offer and the tool
 * list (`GET /api/v1/tools`).
 *
 * @module plugins/tool-configs
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { toolRegistry } from './tool-registry';

const logger = createServiceLogger('ToolConfigs');

/**
 * Every registered tool plugin's saved configuration, keyed by its registry
 * key (`metadata.toolName`). A plugin with nothing saved (no row, or only its
 * on/off switch's empty row), or whose owner the registry does not know, is
 * absent. Hand the map to the registry, which gives each plugin only its own
 * entry, or its own defaults (`toolRegistry.configFor`). Throws when the configurations cannot be
 * read; each caller decides what a failed read means.
 */
export async function loadSavedToolConfigs(): Promise<Map<string, Record<string, unknown>>> {
  const rows = await getRepositories().pluginConfigs.findAll();
  const byPlugin = new Map(rows.map((row) => [row.pluginName, row.config as Record<string, unknown>]));

  const configs = new Map<string, Record<string, unknown>>();
  const unowned: string[] = [];
  for (const key of toolRegistry.getPluginNames()) {
    const owner = toolRegistry.getOwningPluginName(key);
    if (!owner) {
      unowned.push(key);
      continue;
    }
    const config = byPlugin.get(owner);
    // A row with no settings is only the plugin's on/off switch: nothing is
    // saved, so the plugin gets its own defaults (`toolRegistry.configFor`).
    if (config && Object.keys(config).length > 0) configs.set(key, config);
  }

  logger.debug('Saved tool plugin configurations read', {
    registered: toolRegistry.getPluginNames().length,
    configured: [...configs.keys()],
    ...(unowned.length > 0 ? { unowned } : {}),
  });
  return configs;
}
