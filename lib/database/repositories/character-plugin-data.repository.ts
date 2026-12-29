/**
 * Character Plugin Data Repository
 *
 * Backend-agnostic repository for per-character, per-plugin metadata.
 * Works with SQLite through the database abstraction layer.
 * Each entry stores arbitrary JSON data for a specific plugin on a specific character.
 */

import { CharacterPluginData } from '@/lib/schemas/character-plugin-data.types';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter, QueryOptions } from '../interfaces';
import { decodePluginData, encodePluginData } from './character-plugin-data-codec';
import { logger } from '@/lib/logger';
import { characterPluginData } from '../tables/characters';

/**
 * Character Plugin Data Repository
 * Implements CRUD operations for per-character per-plugin metadata.
 */
export class CharacterPluginDataRepository extends AbstractBaseRepository<CharacterPluginData> {
  constructor() {
    super(characterPluginData);
  }

  // `data` is stored as JSON text and decoded by every finder of the base class
  // (see character-plugin-data-codec.ts), so a caller only ever has the value.

  private decoded(entry: CharacterPluginData): CharacterPluginData {
    return { ...entry, data: decodePluginData(entry.data) };
  }

  protected override toPersistedRow(validated: CharacterPluginData): CharacterPluginData {
    return { ...validated, data: encodePluginData(validated.data) };
  }

  protected override async readForUpdate(id: string): Promise<CharacterPluginData | null> {
    const stored = await super.readForUpdate(id);
    return stored ? this.decoded(stored) : null;
  }

  protected override async _findById(id: string): Promise<CharacterPluginData | null> {
    const found = await super._findById(id);
    return found ? this.decoded(found) : null;
  }

  protected override async _findAll(): Promise<CharacterPluginData[]> {
    return (await super._findAll()).map((entry) => this.decoded(entry));
  }

  protected override async findByFilter(
    filter: TypedQueryFilter<CharacterPluginData>,
    options?: QueryOptions
  ): Promise<CharacterPluginData[]> {
    return (await super.findByFilter(filter, options)).map((entry) => this.decoded(entry));
  }

  protected override async findOneByFilter(
    filter: TypedQueryFilter<CharacterPluginData>
  ): Promise<CharacterPluginData | null> {
    const found = await super.findOneByFilter(filter);
    return found ? this.decoded(found) : null;
  }

  protected override async findByFilterOrThrow(
    filter: TypedQueryFilter<CharacterPluginData>,
    options?: QueryOptions
  ): Promise<CharacterPluginData[]> {
    return (await super.findByFilterOrThrow(filter, options)).map((entry) => this.decoded(entry));
  }

  protected override async readEveryWhere(filter: TypedQueryFilter<CharacterPluginData>, options?: QueryOptions): Promise<EveryRow<CharacterPluginData>> {
    const { rows, skipped } = await super.readEveryWhere(filter, options);
    return { rows: rows.map((row) => this.decoded(row)), skipped };
  }

  protected override async findOneByFilterOrThrow(
    filter: TypedQueryFilter<CharacterPluginData>
  ): Promise<CharacterPluginData | null> {
    const found = await super.findOneByFilterOrThrow(filter);
    return found ? this.decoded(found) : null;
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
   * Every plugin's data for a character, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfCharacter(characterId: string): Promise<EveryRow<CharacterPluginData>> {
    return this.readEveryWhere({ characterId } as TypedQueryFilter<CharacterPluginData>);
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
   * If an entry already exists for the character+plugin pair, it replaces the
   * data. The read is strict and a lost race on the (characterId, pluginName)
   * unique constraint resolves to the winning row (#414).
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
    const { row, created } = await this.upsertByKey({
      key: { characterId, pluginName },
      create: () => ({ characterId, pluginName, data }),
      update: () => ({ data }),
    });
    logger.debug('Character plugin data saved', { characterId, pluginName, entryId: row.id, created });
    return row;
  }

  /**
   * Delete plugin data for a specific character and plugin
   * @param characterId The character ID
   * @param pluginName The plugin name
   * @returns True if deleted, false if not found
   */
  async deleteByCharacterAndPlugin(characterId: string, pluginName: string): Promise<boolean> {
    return this.safeWrite(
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
    return this.safeWrite(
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
