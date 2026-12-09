/**
 * Plugin Configuration Repository
 *
 * Backend-agnostic repository for plugin configuration entities.
 * Works with SQLite through the database abstraction layer.
 * Configuration is stored per plugin.
 */

import { PluginConfig, PluginConfigSchema } from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import { logger } from '@/lib/logger';

/**
 * Plugin Configuration Repository
 * Implements CRUD operations for plugin configs and plugin-specific queries.
 */
export class PluginConfigRepository extends AbstractBaseRepository<PluginConfig> {
  constructor() {
    super('plugin_configs', PluginConfigSchema);
  }

  /**
   * Find a plugin's config by plugin name
   * @param pluginName The plugin name
   * @returns Promise<PluginConfig | null> The config if found, null otherwise
   */
  async findByPlugin(pluginName: string): Promise<PluginConfig | null> {
    return this.safeQuery(
      () => this.findOneByFilter({
        pluginName,
      }),
      'Error finding plugin config by plugin',
      { pluginName },
      null
    );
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
