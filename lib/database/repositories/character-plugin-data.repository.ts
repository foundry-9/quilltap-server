/**
 * Character Plugin Data Repository
 *
 * Backend-agnostic repository for per-character, per-plugin metadata.
 * Works with SQLite through the database abstraction layer.
 * Each entry stores arbitrary JSON data for a specific plugin on a specific character.
 */

import { CharacterPluginData, CharacterPluginDataSchema } from '@/lib/schemas/character-plugin-data.types';
import { AbstractBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { logger } from '@/lib/logger';

/**
 * Character Plugin Data Repository
 * Implements CRUD operations for per-character per-plugin metadata.
 */
export class CharacterPluginDataRepository extends AbstractBaseRepository<CharacterPluginData> {
  constructor() {
    super('character_plugin_data', CharacterPluginDataSchema);
  }

  /**
   * Find all plugin data for a specific character
   * @param characterId The character ID
   * @returns All plugin data entries for this character
   */
  async findByCharacterId(characterId: string): Promise<CharacterPluginData[]> {
    return this.safeQuery(
      () => this.findByFilter({ characterId } as TypedQueryFilter<CharacterPluginData>),
      'Error finding plugin data by character ID',
      { characterId },
      []
    );
  }

  /**
   * Find plugin data for a specific character and plugin combination
   * @param characterId The character ID
   * @param pluginName The plugin name
   * @returns The plugin data entry if found, null otherwise
   */
  async findByCharacterAndPlugin(characterId: string, pluginName: string): Promise<CharacterPluginData | null> {
    return this.safeQuery(
      () => this.findOneByFilter({
        characterId,
        pluginName,
      } as TypedQueryFilter<CharacterPluginData>),
      'Error finding plugin data by character and plugin',
      { characterId, pluginName },
      null
    );
  }

  /**
   * Create or update plugin data for a character/plugin combination.
   * If an entry already exists for the character+plugin pair, it replaces the data.
   * @param characterId The character ID
   * @param pluginName The plugin name
   * @param data The JSON data to store
   * @returns The created or updated entry
   */
  async upsert(
    characterId: string,
    pluginName: string,
    data: unknown
  ): Promise<CharacterPluginData> {
    const existing = await this.findByCharacterAndPlugin(characterId, pluginName);

    if (existing) {
      const updated = await this.update(existing.id, { data });
      if (!updated) {
        throw new Error(`Failed to update plugin data for ${pluginName} on character ${characterId}`);
      }
      return updated;
    }

    const created = await this.create({
      characterId,
      pluginName,
      data,
    });
    return created;
  }

  /**
   * Delete plugin data for a specific character and plugin
   * @param characterId The character ID
   * @param pluginName The plugin name
   * @returns True if deleted, false if not found
   */
  async deleteByCharacterAndPlugin(characterId: string, pluginName: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const existing = await this.findByCharacterAndPlugin(characterId, pluginName);
        if (!existing) {
          return false;
        }
        return this._delete(existing.id);
      },
      'Error deleting plugin data by character and plugin',
      { characterId, pluginName }
    );
  }

  /**
   * Delete all plugin data for a character (used when character is deleted)
   * @param characterId The character ID
   * @returns Number of entries deleted
   */
  async deleteByCharacterId(characterId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.deleteMany({ characterId } as TypedQueryFilter<CharacterPluginData>);

        if (count > 0) {
          logger.info('Deleted all plugin data for character', {
            characterId,
            deletedCount: count,
          });
        }

        return count;
      },
      'Error deleting plugin data by character ID',
      { characterId }
    );
  }

  /**
   * Get all plugin data for a character as a record keyed by plugin name.
   * Useful for building the pluginData map.
   * @param characterId The character ID
   * @returns Record mapping pluginName to its JSON data
   */
  async getPluginDataMap(characterId: string): Promise<Record<string, unknown>> {
    const entries = await this.findByCharacterId(characterId);
    const map: Record<string, unknown> = {};
    for (const entry of entries) {
      map[entry.pluginName] = entry.data;
    }
    return map;
  }
}
