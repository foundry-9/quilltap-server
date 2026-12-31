/**
 * Vault Wardrobe Refresh
 *
 * Startup task that projects every linked character vault's wardrobe into the
 * `Wardrobe/<title>.md` folder layout from the legacy `wardrobe_items` rows
 * and deletes any legacy `wardrobe.json` left over from the older single-file
 * format. The read overlay treats vault wardrobe files as authoritative
 * post-cutover, so this brings every vault onto the folder format the moment
 * the user upgrades.
 *
 * Two passes:
 *
 * - **The first pass** runs once per database, gated by the
 *   `wardrobe_folder_migrated_v1` flag in `instance_settings`. It projects
 *   every character that has a vault and records the ones that owned rows in
 *   `wardrobe_folder_projected_characters_v1`. A character with no vault is
 *   skipped.
 * - **The catch-up pass** runs at every later start while `wardrobe_items`
 *   still holds rows. A character skipped by the first pass may have been
 *   given a vault since; its rows are added to that vault here and the
 *   character recorded. `drop-wardrobe-items-table-v1` waits for that record
 *   (or for the rows to be found in the vault), so the table is never dropped
 *   with a character's rows projected nowhere (#761). Unlike the first pass it
 *   only adds: whatever the vault already holds stays.
 *
 * Chained after `backfillCharacterVaults` + `migrateVaultPhysicalFiles` so
 * vaults created that morning are already in the folder shape.
 *
 * @module startup/refresh-vault-wardrobe
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { projectVaultWardrobe } from '@/lib/wardrobe/vault-sync';
import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';
import { hasAnyLegacyWardrobeRows, readLegacyWardrobeRows } from '@/migrations/lib/legacy-wardrobe-rows';
import { PROJECTED_CHARACTERS_KEY, readProjectedCharacterIds } from '@/migrations/lib/wardrobe-projection-evidence';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';

const logger = createServiceLogger('Startup:VaultWardrobeRefresh');

const REFRESH_FLAG_KEY = 'wardrobe_folder_migrated_v1';

export interface VaultWardrobeRefreshResult {
  scanned: number;
  refreshed: number;
  skipped: number;
  errors: number;
  /** The first pass had already run; any work this time was catch-up. */
  alreadyDone: boolean;
  /** Characters whose rows the catch-up pass added to a vault made since. */
  caughtUp: number;
}

export async function refreshVaultWardrobe(): Promise<VaultWardrobeRefreshResult> {
  const result: VaultWardrobeRefreshResult = {
    scanned: 0,
    refreshed: 0,
    skipped: 0,
    errors: 0,
    alreadyDone: false,
    caughtUp: 0,
  };

  if (hasRefreshRun()) {
    result.alreadyDone = true;
    if (hasAnyLegacyWardrobeRows()) {
      await catchUpLateVaults(result);
    }
    return result;
  }

  // Nothing to project: a database born after the cutover has the legacy
  // table but no rows, and its vaults are already canonical. Projecting the
  // empty rows would wipe them — on a fresh instance that deleted the sample
  // characters' wardrobes the seed import had just written.
  if (!hasAnyLegacyWardrobeRows()) {
    logger.info('Vault wardrobe refresh: no legacy wardrobe rows; vaults left as they are');
    markRefreshRun();
    return result;
  }

  const repos = getRepositories();
  const characters = await repos.characters.findAllRaw();
  result.scanned = characters.length;
  const projected = new Set<string>();

  logger.info('Vault wardrobe refresh scanning', { total: characters.length });

  await forEachRow(characters, async (character) => {
    if (!character.characterDocumentMountPointId) {
      result.skipped++;
      return;
    }

    const mountPointId = character.characterDocumentMountPointId;

    try {
      const items = readLegacyWardrobeRows(character.id);
      if (!(await storeTakesWrites(mountPointId, 'startup.refreshVaultWardrobe'))) {
        // Not recorded as projected, so the catch-up pass finds the rows once it does.
        logger.debug('Vault wardrobe refresh: a vault that takes no write waits', { characterId: character.id, mountPointId, items: items.length });
        result.skipped++;
        return;
      }

      // Outfit presets no longer exist as a separate concept — composite
      // wardrobe items (with `componentItemIds`) replace them entirely and
      // round-trip via the same `Wardrobe/` folder.
      await projectVaultWardrobe(mountPointId, character.id, items);

      if (items.length > 0) projected.add(character.id);
      result.refreshed++;
    } catch (err) {
      result.errors++;
      logger.error('Failed to migrate wardrobe folders for character', {
        characterId: character.id,
        mountPointId,
        error: getErrorMessage(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
  });

  // Mark complete only if no per-character failures — otherwise leave the
  // flag unset so the next startup retries the characters that errored. The
  // record goes first: the flag must never stand without it.
  if (result.errors === 0) {
    recordProjected(projected);
    markRefreshRun();
  }

  logger.info('Vault wardrobe refresh complete', result);
  return result;
}

/**
 * Add the legacy rows of every character the first pass could not project
 * (no vault then, a vault now) to its vault, and record it.
 *
 * A character already recorded is left alone. One whose vault already holds
 * any of its rows was projected before the record existed, and is recorded
 * without a write. Otherwise the rows are added to whatever the vault holds;
 * nothing there is replaced or removed.
 */
async function catchUpLateVaults(result: VaultWardrobeRefreshResult): Promise<void> {
  const db = getRawDatabase();
  if (!db) return;
  const recorded = readProjectedCharacterIds(db);
  const owners = (
    db
      .prepare(`SELECT DISTINCT "characterId" AS id FROM "wardrobe_items" WHERE "characterId" IS NOT NULL`)
      .all() as Array<{ id: string }>
  )
    .map((row) => row.id)
    .filter((id) => !recorded.has(id));
  if (owners.length === 0) {
    logger.debug('Vault wardrobe catch-up: every character with legacy rows is recorded');
    return;
  }

  const repos = getRepositories();
  const charactersById = new Map((await repos.characters.findAllRaw()).map((c) => [c.id, c]));
  let changed = false;

  await forEachRow(owners, async (characterId) => {
    const mountPointId = charactersById.get(characterId)?.characterDocumentMountPointId;
    if (!mountPointId) {
      // Still no vault (or the character is gone): the drop keeps waiting on
      // a living one, and a later start tries again.
      result.skipped++;
      return;
    }
    result.scanned++;
    try {
      if (!(await storeTakesWrites(mountPointId, 'startup.refreshVaultWardrobe'))) {
        logger.debug('Vault wardrobe catch-up: a vault that takes no write waits', { characterId, mountPointId });
        result.skipped++;
        return;
      }
      const legacy = readLegacyWardrobeRows(characterId);
      const vault = await readCharacterVaultWardrobe(mountPointId, characterId);
      const current = vault?.items ?? [];
      const currentIds = new Set(current.map((item) => item.id));
      if (legacy.some((item) => currentIds.has(item.id))) {
        logger.debug('Vault wardrobe catch-up: rows already in the vault; recording the character', {
          characterId,
          mountPointId,
        });
      } else {
        await projectVaultWardrobe(mountPointId, characterId, [...current, ...legacy], {
          duplicatePaths: vault?.duplicatePaths ?? new Set<string>(),
          pathById: vault?.pathById ?? new Map<string, string>(),
        });
        result.caughtUp++;
        logger.info('Vault wardrobe catch-up: legacy rows added to a vault made after the first pass', {
          characterId,
          mountPointId,
          items: legacy.length,
        });
      }
      recorded.add(characterId);
      changed = true;
    } catch (err) {
      result.errors++;
      logger.error('Vault wardrobe catch-up failed for character; its rows stay in the table', {
        characterId,
        mountPointId,
        error: getErrorMessage(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
  });

  if (changed) recordProjected(recorded);
  logger.info('Vault wardrobe catch-up complete', result);
}

function recordProjected(characterIds: ReadonlySet<string>): void {
  try {
    writeInstanceSettingTextSync(PROJECTED_CHARACTERS_KEY, JSON.stringify(Array.from(characterIds).sort()));
  } catch (err) {
    logger.warn('Failed to record which characters had their wardrobe projected', {
      error: getErrorMessage(err),
    });
  }
}

function hasRefreshRun(): boolean {
  try {
    return readInstanceSettingTextSync(REFRESH_FLAG_KEY) === 'true';
  } catch (err) {
    logger.warn('Failed to read wardrobe refresh flag; treating as not-yet-run', {
      error: getErrorMessage(err),
    });
    return false;
  }
}

function markRefreshRun(): void {
  try {
    writeInstanceSettingTextSync(REFRESH_FLAG_KEY, 'true');
  } catch (err) {
    logger.warn('Failed to record wardrobe refresh flag', {
      error: getErrorMessage(err),
    });
  }
}
