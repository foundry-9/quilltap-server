/**
 * The configuration a plugin runs with, and the one its settings form shows.
 *
 * Three layers, later over earlier: the defaults the manifest's
 * `configSchema` declares, then the plugin's own `getDefaultConfig()` (tool
 * plugins), then the saved settings (`plugin_configs`). The tool registry
 * calls a tool plugin with this (`toolRegistry.configFor`) and
 * `GET /api/v1/plugins/[name]?action=get-config` answers it, so a default the
 * form shows is the default a call gets (#602).
 *
 * @module plugins/effective-config
 */

import { logger } from '@/lib/logger';
import { getPlugin } from './registry';

/** The defaults a manifest `configSchema` declares, by field key. */
export function configSchemaDefaults(configSchema: unknown): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (!Array.isArray(configSchema)) return defaults;
  for (const field of configSchema) {
    if (!field || typeof field !== 'object') continue;
    const { key, default: value } = field as { key?: unknown; default?: unknown };
    if (typeof key === 'string' && value !== undefined) defaults[key] = value;
  }
  return defaults;
}

/**
 * A plugin's effective configuration.
 *
 * @param pluginName The plugin's manifest name (the name its settings are
 *   saved under); null when unknown, which leaves the manifest layer out
 * @param layers `pluginDefaults` from the plugin's `getDefaultConfig()`, and
 *   the `saved` settings, either absent
 */
export function effectivePluginConfig(
  pluginName: string | null,
  layers: { pluginDefaults?: Record<string, unknown> | null; saved?: Record<string, unknown> | null },
): Record<string, unknown> {
  const manifest = pluginName ? getPlugin(pluginName)?.manifest : undefined;
  const schemaDefaults = configSchemaDefaults(manifest?.configSchema);
  const effective = {
    ...schemaDefaults,
    ...(layers.pluginDefaults ?? {}),
    ...(layers.saved ?? {}),
  };
  logger.debug('Effective plugin configuration resolved', {
    context: 'plugins.effective-config',
    pluginName,
    schemaDefaultKeys: Object.keys(schemaDefaults).length,
    pluginDefaultKeys: Object.keys(layers.pluginDefaults ?? {}).length,
    savedKeys: Object.keys(layers.saved ?? {}).length,
  });
  return effective;
}
