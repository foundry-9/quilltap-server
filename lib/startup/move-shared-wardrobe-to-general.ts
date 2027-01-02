/**
 * Move Shared Wardrobe Archetypes into Quilltap General
 *
 * One-time startup task that completes the wardrobe vault cutover for *shared*
 * items. Character-owned wardrobe already lives in each character's vault; the
 * old `characterId = null` archetype rows in `wardrobe_items` had no vault, so
 * this task writes each into the singleton "Quilltap General" mount under a
 * `Wardrobe/` folder (the same `Wardrobe/*.md` frontmatter format) and then
 * deletes the moved DB rows.
 *
 * Why a startup task and not a migration: migrations run in `run-migrations`, before the
 * mount-index database is initialised, so `writeDatabaseDocument` throws "Mount
 * index database not initialized" there. This runs in `character-vault-backfill` (chained after
 * `refreshVaultWardrobe`), where vault writes work — the same place character
 * wardrobe is projected.
 *
 * Nothing that is in Quilltap General is replaced. Each item is written create-only, at
 * the next free name when its own is taken. One whose id a garment there already has was
 * written by an earlier start that could not delete its row: the file is left as it is,
 * whatever a person has made of it since, and the row is deleted.
 *
 * It runs in no write-through scope: a General that takes no write (one being converted,
 * say) is asked first, and the move waits for a later start.
 *
 * Idempotent via the `shared_wardrobe_moved_to_general_v1` flag in
 * `instance_settings`: runs once per database, then no-ops. If the General mount
 * isn't provisioned yet or cannot be read, or some writes fail, the flag is left
 * unset so the next startup retries rather than recording a half-done move.
 *
 * @module startup/move-shared-wardrobe-to-general
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { ensureGeneralWardrobeFolder } from '@/lib/mount-index/general-wardrobe';
import { editDatabaseDocument } from '@/lib/mount-index/database-store';
import { writeDocumentAtFreeName } from '@/lib/mount-index/vault-projection';
import {
  buildWardrobeItemFile,
  isWardrobeInstructionsFileName,
  sanitizeFileName,
  slugifyWardrobeTitle,
} from '@/lib/mount-index/character-vault';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { parseFrontmatter, updateFrontmatterInContent } from '@/lib/doc-edit/markdown-parser';
import { getRepositories } from '@/lib/repositories/factory';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { isWardrobeItemDocumentPath, parseComponentItemsField, wardrobeItemIdForDocument } from '@/lib/wardrobe/vault-parsers';
import { indexWardrobeItemsBySlug, readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Startup:MoveSharedWardrobe');

const FLAG_KEY = 'shared_wardrobe_moved_to_general_v1';
const GENERAL_WARDROBE_FOLDER = 'Wardrobe';

interface ArchetypeRow {
  id: string;
  title: string;
  description: string | null;
  types: string | null;
  componentItemIds: string | null;
  appropriateness: string | null;
  isDefault: number | null;
  migratedFromClothingRecordId: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MoveSharedWardrobeResult {
  moved: number;
  deleted: number;
  skipped: boolean;
  alreadyDone: boolean;
}

function rowToWardrobeItem(row: ArchetypeRow): WardrobeItem {
  let types: WardrobeItem['types'];
  try {
    types = JSON.parse(row.types || '[]');
  } catch {
    types = [];
  }
  let componentItemIds: string[] = [];
  if (row.componentItemIds) {
    try {
      const parsed = JSON.parse(row.componentItemIds);
      if (Array.isArray(parsed)) componentItemIds = parsed.filter((v) => typeof v === 'string');
    } catch {
      componentItemIds = [];
    }
  }
  return {
    id: row.id,
    characterId: null,
    title: row.title,
    description: row.description ?? null,
    types,
    componentItemIds,
    appropriateness: row.appropriateness ?? null,
    isDefault: row.isDefault === 1,
    // The wardrobe_items table never had a `replace` column — archetypes
    // default to additive, matching the new composite default.
    replace: false,
    migratedFromClothingRecordId: row.migratedFromClothingRecordId ?? null,
    archivedAt: row.archivedAt ?? null,
    folder: '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The id of every garment file in the store, one that the wardrobe cannot list included. */
async function garmentIdsIn(mountPointId: string): Promise<Set<string>> {
  const documents = await withStrictRepositoryFailures(() => getRepositories().docMountDocuments.findManyByMountPointsInFolder(
    [mountPointId], GENERAL_WARDROBE_FOLDER, '.md', { recursive: true }));
  return new Set(documents.filter((doc) => isWardrobeItemDocumentPath(doc.relativePath)).map(wardrobeItemIdForDocument));
}

/**
 * An outfit in General may name its parts by the slug of their titles. When an item of
 * the same title arrives, the slug can come to mean that one, so such an outfit is made
 * to name the part it has by its id, before anything is moved.
 */
async function nameSharedPartsById(mountPointId: string, arriving: readonly WardrobeItem[]): Promise<void> {
  const slugs = new Set(arriving.map((item) => slugifyWardrobeTitle(item.title)));
  const wardrobe = await withStrictRepositoryFailures(() => readCharacterVaultWardrobe(mountPointId));
  if (!wardrobe || slugs.size === 0) return;
  const { itemBySlug } = indexWardrobeItemsBySlug(wardrobe.items);
  const byId = (ref: string): string => (slugs.has(ref) && itemBySlug.get(ref)?.id) || ref;
  for (const outfit of wardrobe.items.filter((item) => item.componentItemIds.length > 0)) {
    const path = wardrobe.pathById?.get(outfit.id);
    if (!path) continue;
    const { outcome } = await editDatabaseDocument(mountPointId, path, ({ text }) => {
      const refs = parseComponentItemsField(parseFrontmatter(text).data?.componentItems);
      return refs.some((ref) => byId(ref) !== ref) ? updateFrontmatterInContent(text, { componentItems: refs.map(byId) }) : null;
    });
    if (outcome === 'written') logger.debug('An outfit in Quilltap General names its parts by id, a shared item of the same title coming', { itemId: outfit.id });
  }
}

export async function moveSharedWardrobeToGeneral(): Promise<MoveSharedWardrobeResult> {
  const result: MoveSharedWardrobeResult = {
    moved: 0,
    deleted: 0,
    skipped: false,
    alreadyDone: false,
  };

  if (hasRun()) {
    result.alreadyDone = true;
    return result;
  }

  const db = getRawDatabase();
  if (!db) {
    result.skipped = true;
    return result;
  }

  // No wardrobe_items table (fresh install never had archetypes) → mark done.
  const tableExists = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='wardrobe_items'`)
    .get();
  if (!tableExists) {
    markRun();
    result.alreadyDone = true;
    return result;
  }

  const rows = db
    .prepare(
      `SELECT "id", "title", "description", "types", "componentItemIds",
              "appropriateness", "isDefault", "migratedFromClothingRecordId",
              "archivedAt", "createdAt", "updatedAt"
       FROM "wardrobe_items" WHERE "characterId" IS NULL`,
    )
    .all() as ArchetypeRow[];

  if (rows.length === 0) {
    // Nothing shared to move — done forever.
    markRun();
    result.alreadyDone = true;
    return result;
  }

  const generalMountPointId = await getGeneralMountPointId();
  if (!generalMountPointId) {
    // Provisioning migration hasn't run yet — defer (don't set the flag).
    logger.warn('Quilltap General mount not provisioned yet; deferring shared-wardrobe move', {
      shared: rows.length,
    });
    result.skipped = true;
    return result;
  }

  if (!(await storeTakesWrites(generalMountPointId, 'startup.moveSharedWardrobeToGeneral'))) {
    logger.debug('Quilltap General takes no write; the shared wardrobe is moved at a later start', { shared: rows.length });
    result.skipped = true;
    return result;
  }

  await ensureGeneralWardrobeFolder();

  const archetypes = rows.map(rowToWardrobeItem);
  let inGeneral: Set<string>;
  try {
    inGeneral = await garmentIdsIn(generalMountPointId);
    await nameSharedPartsById(generalMountPointId, archetypes.filter((item) => !inGeneral.has(item.id)));
  } catch (err) {
    logger.warn('What is in Quilltap General could not be read or settled; the shared wardrobe is moved at a later start', {
      shared: rows.length, error: getErrorMessage(err),
    });
    result.skipped = true;
    return result;
  }

  logger.info('Moving shared wardrobe archetypes into Quilltap General', {
    count: archetypes.length,
    alreadyThere: inGeneral.size,
    generalMountPointId,
  });

  const movedIds: string[] = [];
  for (const item of archetypes) {
    if (inGeneral.has(item.id)) {
      logger.debug('A shared wardrobe item is in Quilltap General already; its file is left as it is', { itemId: item.id });
      movedIds.push(item.id);
      continue;
    }
    try {
      await writeDocumentAtFreeName(
        generalMountPointId,
        `${GENERAL_WARDROBE_FOLDER}/${sanitizeFileName(item.title)}.md`,
        // Parts by id: a slug can be that of a garment in General too. The next wardrobe
        // save there writes slugs again where they are clear.
        buildWardrobeItemFile(item, new Map()),
        { isReserved: isWardrobeInstructionsFileName },
      );
      movedIds.push(item.id);
    } catch (err) {
      logger.error('Failed to write shared wardrobe item into Quilltap General', {
        itemId: item.id,
        title: item.title,
        error: getErrorMessage(err),
      });
    }
  }
  result.moved = movedIds.length;

  // Delete the rows we successfully wrote.
  if (movedIds.length > 0) {
    result.deleted = unitOfWork('main', 'Shared wardrobe move', (tx) => {
      const stmt = tx.db.prepare(`DELETE FROM "wardrobe_items" WHERE "id" = ?`);
      return movedIds.reduce((deleted, id) => deleted + stmt.run(id).changes, 0);
    });
  }

  // Only mark complete if everything moved; otherwise retry stragglers next boot.
  if (movedIds.length === archetypes.length) {
    markRun();
  } else {
    logger.warn('Some shared wardrobe items could not be moved; will retry next startup', {
      moved: movedIds.length,
      total: archetypes.length,
    });
  }

  logger.info('Shared wardrobe move complete', result);
  return result;
}

function hasRun(): boolean {
  try {
    return readInstanceSettingTextSync(FLAG_KEY) === 'true';
  } catch {
    return false;
  }
}

function markRun(): void {
  try {
    writeInstanceSettingTextSync(FLAG_KEY, 'true');
  } catch (err) {
    logger.warn('Failed to record shared-wardrobe move flag', {
      error: getErrorMessage(err),
    });
  }
}
