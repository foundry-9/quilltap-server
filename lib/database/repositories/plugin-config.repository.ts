/**
 * Plugin Configuration Repository
 *
 * Backend-agnostic repository for plugin configuration entities.
 * Works with SQLite through the database abstraction layer.
 * Configuration is stored per plugin.
 */

import { PluginConfig } from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import { logger } from '@/lib/logger';
import { pluginConfigs } from '../tables/settings';

/**
 * Plugin Configuration Repository
 * Implements CRUD operations for plugin configs and plugin-specific queries.
 */
export class PluginConfigRepository extends AbstractBaseRepository<PluginConfig> {
  constructor() {
    super(pluginConfigs);
  }

  /**
   * Find a plugin's config by plugin name
   * @param pluginName The plugin name
   * @returns Promise<PluginConfig | null> The config, or null only when none is
   *   saved: the Configure form opens on this answer and saves every field
   * @throws when the read fails or the stored row does not validate
   */
  async findByPlugin(pluginName: string): Promise<PluginConfig | null> {
    return this.findOneByFilterOrThrow({ pluginName });
  }

  /**
   * Every plugin's saved configuration, or a throw when the table cannot be
   * read: for a caller that must not mistake "could not be read" for "nothing
   * saved" (`loadSavedToolConfigs`, #1080). Rows that fail validation are
   * dropped, as in `findAll`.
   *
   * @throws whatever the underlying query threw
   */
  async findAllOrThrow(): Promise<PluginConfig[]> {
    const configs = await this._findAllOrThrow();
    logger.debug('Read every saved plugin configuration (strict)', { found: configs.length });
    return configs;
  }

  /**
   * The saved on/off choice of every plugin that has one, read from the
   * `pluginName` and `enabled` columns alone, or a throw when the table cannot
   * be read. The plugin loader reads the choices through this, for two
   * reasons: a failed read is never taken for "no choices saved" (`findAll`
   * reports a failed read as an empty list), and a row whose other fields fail
   * validation still gives its choice (`findAll` drops such a row), so a
   * plugin saved as off is read as off whatever else its row holds.
   *
   * @throws whatever the underlying query threw
   */
  async findEnablementChoicesOrThrow(): Promise<Array<{ pluginName: string; enabled: boolean }>> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const rows = (await collection.find({})) as Array<Record<string, unknown>>;
      const choices: Array<{ pluginName: string; enabled: boolean }> = [];
      for (const row of rows) {
        const pluginName = row.pluginName;
        if (typeof pluginName !== 'string' || pluginName === '') continue;
        const enabled = row.enabled;
        if (enabled === true || enabled === 1) choices.push({ pluginName, enabled: true });
        else if (enabled === false || enabled === 0) choices.push({ pluginName, enabled: false });
      }
      logger.debug('Read the saved plugin on/off choices', { rows: rows.length, choices: choices.length });
      return choices;
    }, 'Error reading the saved plugin on/off choices');
  }

  /**
   * Update a plugin's config (creates it if it does not exist).
   * One row per plugin: the read is strict and a lost race on the unique
   * constraint resolves to the winning row (#414).
   * @param pluginName The plugin name
   * @param config The configuration values to set
   * @param enabled Optional enable flag. Omit to leave it untouched;
   *   backup restore and `.qtap` import both pass it so a plugin the user had
   *   switched off doesn't come back on.
   * @returns Promise<PluginConfig> The updated or created config
   */
  async upsertForPlugin(
    pluginName: string,
    config: Record<string, unknown>,
    enabled?: boolean
  ): Promise<PluginConfig> {
    const { row, created } = await this.upsertByKey({
      key: { pluginName },
      create: () => ({
        pluginName,
        config,
        ...(enabled !== undefined && { enabled }),
      }),
      // Merge the new config over the stored one.
      update: (existing) => ({
        config: { ...existing.config, ...config },
        ...(enabled !== undefined && { enabled }),
      }),
    });
    logger.debug('Plugin config saved', { pluginName, configId: row.id, created });
    return row;
  }
}
