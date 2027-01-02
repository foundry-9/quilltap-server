/**
 * Import characters and their per-character sidecars: wardrobe items (folding
 * pre-rework outfit presets into composites) and plugin data. Also migrates
 * the legacy single-`scenario` string field to the `scenarios` array shape.
 *
 * @module import/quilltap-import/import-characters
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { CharacterSystemPromptSchema } from '@/lib/schemas/character.types';
import {
  PHYSICAL_PROMPT_LIMITS,
  fitPhysicalPrompt,
  type PhysicalPromptField,
} from '@/lib/characters/physical-description-limits';
import type { Character } from '@/lib/schemas/types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import type { ExportedCharacter, ExportedWardrobeItem } from '@/lib/export/types';
import { type LegacyOutfitPreset, legacyPresetToComposite } from './legacy-presets';
import { type ImportOptions, type IdMappingState, type ImportCounts, arriveTagsOfWritten, countsFrom, noteWritten } from './types';
import { insertUnderPolicy, OutcomeTally } from '@/lib/backup/insert-policy';
import { archivedPluginData, type PluginDataArchiveManifest } from '@/lib/database/repositories/character-plugin-data-codec';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

/**
 * Convert a legacy character with a `scenario` string field to the new `scenarios` array format.
 * Used when importing old .qtap files that predate the scenarios schema change.
 */
function migrateCharacterScenarios(character: any): any {
  // If already has scenarios array, nothing to do
  if (character.scenarios !== undefined) {
    return character;
  }
  // If has old scenario string, convert to scenarios array
  if (typeof character.scenario === 'string' && character.scenario) {
    const now = new Date().toISOString();
    return {
      ...character,
      scenarios: [{
        id: randomUUID(),
        title: 'Default',
        content: character.scenario,
        createdAt: now,
        updatedAt: now,
      }],
    };
  }
  // No scenario field at all — return with empty scenarios array
  return {
    ...character,
    scenarios: [],
  };
}

const SYSTEM_PROMPT_NAME_MAX = CharacterSystemPromptSchema.shape.name.maxLength ?? 100;

/**
 * Fit the two fields a well-made file can carry past their caps: an image
 * prompt that Search & Replace lengthened in the vault (the vault reader has
 * no cap), and a system prompt's name a model wrote too long. Only the scaffold
 * vault gets the shortened text; a vault that came in the bundle replaces it.
 */
function fitToSchemaCaps(character: any): any {
  const physical = character.physicalDescription;
  const fitted: string[] = [];
  const next = { ...character };
  if (physical && typeof physical === 'object') {
    const fittedPhysical = { ...physical };
    for (const field of Object.keys(PHYSICAL_PROMPT_LIMITS) as PhysicalPromptField[]) {
      const value = physical[field];
      if (typeof value !== 'string' || value.length <= PHYSICAL_PROMPT_LIMITS[field]) continue;
      fittedPhysical[field] = fitPhysicalPrompt(field, value);
      fitted.push(`physicalDescription.${field}`);
    }
    next.physicalDescription = fittedPhysical;
  }
  if (Array.isArray(character.systemPrompts)) {
    next.systemPrompts = character.systemPrompts.map((prompt: any) => {
      if (typeof prompt?.name !== 'string' || prompt.name.length <= SYSTEM_PROMPT_NAME_MAX) return prompt;
      fitted.push('systemPrompts.name');
      return { ...prompt, name: prompt.name.slice(0, SYSTEM_PROMPT_NAME_MAX).trim() };
    });
  }
  if (fitted.length === 0) return character;
  moduleLogger.debug('Shortened imported character fields to their caps', { characterId: character.id, fitted });
  return next;
}

/**
 * Record which vault mount point the bundle claimed for a character we just
 * created. `characters.create()` deliberately drops the incoming pointer and
 * provisions a scaffold vault, so this is the only surviving trace of the
 * store the bundle meant — reconciliation needs it to repoint the character at
 * its imported vault and tear the scaffold down.
 *
 * Characters exported before WP A2 carry no vault, so nothing is recorded and
 * reconciliation leaves the scaffold in place.
 */
function rememberBundleVault(
  idMaps: IdMappingState,
  exported: { characterDocumentMountPointId?: string | null },
  newCharacterId: string
): void {
  if (exported.characterDocumentMountPointId) {
    idMaps.characterVaultMounts.set(newCharacterId, exported.characterDocumentMountPointId);
  }
}

export async function importCharacters(
  characters: Character[],
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[],
  manifest?: PluginDataArchiveManifest
): Promise<ImportCounts> {
  const tally = new OutcomeTally();

  // Pre-fetch existing characters for name-based matching (cross-instance
  // imports). The rows: one whose vault cannot be read is here all the same.
  const existingCharacters = await repos.characters.findAllRaw();
  const existingByName = new Map<string, (typeof existingCharacters)[number]>();
  for (const char of existingCharacters) {
    existingByName.set(char.name.toLowerCase(), char);
  }

  for (const rawCharacter of characters) {
    const character = fitToSchemaCaps(migrateCharacterScenarios(rawCharacter));

    // Skip-if-present rehydrate (spec §6/F4): this IS the character being
    // rehydrated — its row survived the archive. Map it to itself and move
    // on. Deliberately NOT via the conflict-strategy 'skip' branch below:
    // that one adds the vault to skippedCharacterVaults, which would drop
    // the very store records this import exists to restore. Nor
    // rememberBundleVault: the character still points at its own vault, so
    // reconciliation must not repoint anything or tear down a "scaffold".
    if (options.preserveIds && idMaps.preserveIdsSkips.has(character.id)) {
      idMaps.characters.set(character.id, character.id);
      tally.add({ status: 'skipped', id: character.id });
      continue;
    }

    const { id: _, userId: __, createdAt, updatedAt, ...charData } = character;

    const outcome = await insertUnderPolicy({
      kind: 'character',
      label: character.name,
      incomingId: character.id,
      strategy: options.conflictStrategy,
      preserveIds: options.preserveIds,
      // By id first (same-instance re-import), then by name (cross-instance).
      findExisting: async () => {
        const byId = await repos.characters.findByIdRaw(character.id);
        if (byId) return byId;
        const nameMatch = existingByName.get(character.name.toLowerCase()) ?? null;
        if (nameMatch) {
          moduleLogger.debug('Character matched by name for cross-instance import', {
            importedId: character.id,
            existingId: nameMatch.id,
            name: character.name,
          });
        }
        return nameMatch;
      },
      // An archived character is a tombstone; only rehydration revives it.
      refuseOverwrite: (existing) => (existing.archivedAt ? 'it is archived; rehydrate it instead' : null),
      assertCreatable: () => repos.characters.assertCreatable(charData),
      // The repository's `update()` cannot take the prompt and scenario
      // collections, so an overwrite replaces the whole character: the new one
      // is built with its vault first and then takes the old one's id, so a
      // failure leaves the old one whole (#1020). Chats, memories and
      // memberships name that id and keep resolving; the bundle's vault
      // replaces the new one in reconciliation (bundle wins, whole-store),
      // exactly as for a new character.
      overwrite: {
        update: async (existing) => {
          // A file that says nothing of the tags leaves those that are here.
          await repos.characters.replaceWith(existing.id, charData.tags ? charData : { ...charData, tags: existing.tags });
          existingByName.delete(existing.name.toLowerCase());
        },
      },
      // create() provisions the vault and projects every managed field
      // (identity / description / manifesto / personality / etc.) into it
      // atomically — no follow-up ensureCharacterVault call is needed.
      create: ({ id, duplicate }) => repos.characters.create(
        duplicate ? { ...charData, name: `${charData.name} (imported)` } : charData,
        id ? { id } : undefined
      ),
      idMap: idMaps.characters,
      warnings,
    });
    tally.add(outcome);
    noteWritten(idMaps, outcome);
    await arriveTagsOfWritten(outcome, rawCharacter as ExportedCharacter, options, idMaps, repos, warnings);

    if (outcome.status === 'skipped' || outcome.status === 'failed' || !outcome.id) {
      // The existing character keeps its own vault untouched, so the
      // bundle's store must not be imported at all — it would land as a
      // store nothing points at. The same for a character that failed: an
      // overwrite would write the bundle's store over the vault the surviving
      // character still uses.
      if (character.characterDocumentMountPointId) {
        idMaps.skippedCharacterVaults.add(character.characterDocumentMountPointId);
        moduleLogger.debug('Leaving out the vault of a character this import did not write', {
          characterId: character.id,
          status: outcome.status,
        });
      }
      continue;
    }

    rememberBundleVault(idMaps, character, outcome.id);

    try {
      // Wardrobe items (folding any legacy outfitPresets into composites for
      // pre-rework `.qtap` exports). wardrobe.create() reprojects the vault's
      // Wardrobe/ folder after each insert.
      await importCharacterWardrobeItems(
        (rawCharacter as ExportedCharacter).wardrobeItems,
        (rawCharacter as ExportedCharacter & { outfitPresets?: LegacyOutfitPreset[] }).outfitPresets,
        outcome.id,
        warnings,
        idMaps.wardrobeItems
      );
      await importCharacterPluginData(
        (rawCharacter as ExportedCharacter).pluginData,
        outcome.id,
        warnings,
        manifest
      );
    } catch (error) {
      warnings.push(
        `Failed to import the wardrobe or plugin data of character "${character.name}": ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import character sidecars', {
        characterId: outcome.id,
        error: getErrorMessage(error),
      });
    }
  }

  return countsFrom(tally);
}

/**
 * Import wardrobe items for a character, assigning them to the new character ID.
 * Skips archetype items (characterId = null) since those are shared and not per-character.
 *
 * Back-compat: pre-rework `.qtap` exports may carry an `outfitPresets` array on
 * the character payload. Each legacy preset is folded into a composite
 * WardrobeItem (preserving preset.id so chat references stay valid). If the
 * import already contains wardrobe items with a non-empty `componentItemIds`,
 * we treat the export as post-rework and skip folding so we don't double-create
 * the same composite.
 */
async function importCharacterWardrobeItems(
  wardrobeItems: ExportedWardrobeItem[] | undefined,
  legacyPresets: LegacyOutfitPreset[] | undefined,
  newCharacterId: string,
  warnings: string[],
  /** Records source item id → minted id for the wear-ledger import. */
  wardrobeItemIdMap: Map<string, string>
): Promise<number> {
  let combined: ExportedWardrobeItem[] = wardrobeItems ? [...wardrobeItems] : [];

  if (legacyPresets && legacyPresets.length > 0) {
    const hasComposites = combined.some(
      (item) => Array.isArray(item.componentItemIds) && item.componentItemIds.length > 0
    );
    if (hasComposites) {
      moduleLogger.debug(
        'Skipping legacy outfit-preset fold; export already contains composite wardrobe items',
        { newCharacterId, legacyPresetCount: legacyPresets.length }
      );
    } else {
      const folded = legacyPresets.map(legacyPresetToComposite);
      moduleLogger.info('Folded legacy outfit presets into composite wardrobe items on import', {
        newCharacterId,
        legacyPresetCount: legacyPresets.length,
        existingWardrobeItemCount: combined.length,
      });
      combined = [...combined, ...folded];
    }
  }

  if (combined.length === 0) return 0;

  const globalRepos = getRepositories();
  let importedCount = 0;

  const importable: ExportedWardrobeItem[] = [];
  for (const item of combined) {
    // Skip archetype items (characterId = null) — they are shared, not per-character
    if (!item.characterId) {
      moduleLogger.debug('Skipping archetype wardrobe item during import', {
        wardrobeItemId: item.id,
        title: item.title,
      });
      continue;
    }
    importable.push(item);
  }

  // Item ids are re-minted on import, so composite `componentItemIds` — which
  // reference the export's original ids — must be remapped to the new ids.
  // Pre-assign every new id, remap the references, and create leaf items
  // before the composites that bundle them so no composite is ever written
  // ahead of its components. References that don't resolve within this
  // character's own items (e.g. archetype components) are dropped with a
  // warning rather than left dangling.
  const newIdByOldId = new Map<string, string>(importable.map((item) => [item.id, randomUUID()]));

  const compositeDepth = (item: WardrobeItem, seen: Set<string>): number => {
    const componentIds = item.componentItemIds ?? [];
    if (componentIds.length === 0 || seen.has(item.id)) return 0;
    seen.add(item.id);
    let max = 0;
    for (const componentId of componentIds) {
      const component = importable.find((i) => i.id === componentId);
      if (component) max = Math.max(max, compositeDepth(component, seen) + 1);
    }
    return max;
  };
  const ordered = [...importable].sort(
    (a, b) => compositeDepth(a, new Set()) - compositeDepth(b, new Set())
  );

  for (const item of ordered) {
    try {
      // `imageFileId` / `_imageFiles` name pictures whose rows have not been
      // minted here yet; `importWardrobeItemImages` re-mints them against the
      // imported vault once it has landed and points the item at its own copy.
      // Until then the item carries no picture rather than a dangling id.
      const {
        id: _,
        characterId: __,
        createdAt,
        updatedAt,
        migratedFromClothingRecordId,
        imageFileId: _imageFileId,
        _imageFiles: _files,
        ...itemData
      } = item;

      const originalComponentIds = item.componentItemIds ?? [];
      const remappedComponentIds = originalComponentIds
        .map((oldId) => newIdByOldId.get(oldId))
        .filter((newId): newId is string => Boolean(newId));
      if (remappedComponentIds.length !== originalComponentIds.length) {
        warnings.push(
          `Wardrobe item "${item.title}" referenced ${originalComponentIds.length - remappedComponentIds.length} component item(s) not present in the import; those references were dropped.`
        );
      }

      await globalRepos.wardrobe.create(
        {
          ...itemData,
          componentItemIds: remappedComponentIds,
          characterId: newCharacterId,
          migratedFromClothingRecordId: null,
        },
        { id: newIdByOldId.get(item.id) }
      );
      importedCount++;
      wardrobeItemIdMap.set(item.id, newIdByOldId.get(item.id) as string);

      moduleLogger.debug('Imported wardrobe item for character', {
        originalId: item.id,
        newCharacterId,
        title: item.title,
      });
    } catch (error) {
      warnings.push(
        `Failed to import wardrobe item "${item.title}": ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import wardrobe item', {
        wardrobeItemId: item.id,
        characterId: newCharacterId,
        error: getErrorMessage(error),
      });
    }
  }

  return importedCount;
}

/**
 * Import plugin data for a character, assigning entries to the new character ID.
 */
async function importCharacterPluginData(
  pluginData: Record<string, unknown> | undefined,
  newCharacterId: string,
  warnings: string[],
  manifest: PluginDataArchiveManifest | undefined
): Promise<number> {
  if (!pluginData || Object.keys(pluginData).length === 0) return 0;

  const globalRepos = getRepositories();
  let importedCount = 0;

  for (const [pluginName, data] of Object.entries(pluginData)) {
    try {
      await globalRepos.characterPluginData.upsert(newCharacterId, pluginName, archivedPluginData(data, manifest));
      importedCount++;

      moduleLogger.debug('Imported plugin data for character', {
        pluginName,
        newCharacterId,
        valuesAreDecoded: manifest?.characterPluginDataDecoded === true,
      });
    } catch (error) {
      warnings.push(
        `Failed to import plugin data for "${pluginName}": ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to import plugin data', {
        pluginName,
        characterId: newCharacterId,
        error: getErrorMessage(error),
      });
    }
  }

  return importedCount;
}
