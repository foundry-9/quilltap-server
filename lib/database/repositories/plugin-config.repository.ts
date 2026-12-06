/**
 * Plugin Configuration Repository
 *
 * Backend-agnostic repository for plugin configuration entities.
 * Works with SQLite through the database abstraction layer.
 * Configuration is stored per-user, per-plugin.
 */

import { PluginConfig, PluginConfigSchema } from '@/lib/schemas/types';
import { UserOwnedBaseRepository } from './base.repository';
import { logger } from '@/lib/logger';

/**
 * Plugin Configuration Repository
 * Implements CRUD operations for plugin configs with user-scoping and plugin-specific queries.
 */
export class PluginConfigRepository extends UserOwnedBaseRepository<PluginConfig> {
  constructor() {
    super('plugin_configs', PluginConfigSchema);
  }

  /**
   * Find plugin config by user ID and plugin name
   * @param userId The user ID
   * @param pluginName The plugin name
   * @returns Promise<PluginConfig | null> The config if found, null otherwise
   */
  async findByUserAndPlugin(userId: string, pluginName: string): Promise<PluginConfig | null> {
    return this.safeQuery(
      () => this.findOneByFilter({
        userId,
        pluginName,
      }),
      'Error finding plugin config by user and plugin',
      { userId, pluginName },
      null
    );
  }

  /**
   * Update config for a user/plugin combination (creates if not exists).
   * One row per (userId, pluginName): the read is strict and a lost race on
   * the unique constraint resolves to the winning row (#414).
   * @param userId The user ID
   * @param pluginName The plugin name
   * @param config The configuration values to set
   * @param enabled Optional per-user enable flag. Omit to leave it untouched;
   *   backup restore and `.qtap` import both pass it so a plugin the user had
   *   switched off doesn't come back on.
   * @returns Promise<PluginConfig> The updated or created config
   */
  async upsertForUserPlugin(
    userId: string,
    pluginName: string,
    config: Record<string, unknown>,
    enabled?: boolean
  ): Promise<PluginConfig> {
    const { row, created } = await this.upsertByKey({
      key: { userId, pluginName },
      create: () => ({
        userId,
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
    logger.debug('Plugin config saved', { userId, pluginName, configId: row.id, created });
    return row;
  }
}
