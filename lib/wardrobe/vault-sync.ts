/**
 * Wardrobe read overlay + vault projection. The vault `Wardrobe/` folder is
 * the sole source of truth for a character's wardrobe items: reads come from
 * it, and the per-write vault writers (plus the one-time startup refresh)
 * project the authoritative item list back out to `Wardrobe/*.md`. There is no
 * DB mirror any more — the `wardrobe_items` table is retired, so there is no
 * sync-back machinery promoting vault items into DB rows.
 *
 * @module database/repositories/vault-overlay/wardrobe-sync
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/locator';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import {
  deleteDatabaseDocument,
  DatabaseStoreError,
} from '@/lib/mount-index/database-store';
import {
  buildWardrobeItemFile,
  buildSlugByItemIdMap,
} from '@/lib/mount-index/character-vault';

import { CHARACTER_WARDROBE_FOLDER, WARDROBE_INSTRUCTIONS_FILENAME } from '@/lib/mount-index/character-vault';
import { CHARACTER_WARDROBE_JSON_PATH } from '@/lib/characters/vault/layout';
import { WARDROBE_RESERVED_FOLDER_SEGMENTS } from '@/lib/wardrobe/folders';
import { hasLinkedVault } from '@/lib/characters/vault/parsers';
import { isWardrobeItemDocument, wardrobeItemFileName } from '@/lib/wardrobe/vault-parsers';
import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';
import { projectArrayIntoVaultFolder, type ProjectionResult } from '@/lib/mount-index/vault-projection';
import { asOneChange } from '@/lib/process/one-change';
import { besideToolCall } from '@/lib/process/tool-call';
import { getErrorMessage } from '@/lib/error-utils';

export interface WardrobeOverlayOptions {
  /** Include items whose archivedAt is non-null. Default false. */
  includeArchived?: boolean;
}

/**
 * Read a character's wardrobe items from the authoritative vault `Wardrobe/`
 * folder. Every character has a linked vault after the wardrobe cutover, so a
 * missing vault (or an unreadable wardrobe folder) is a misconfiguration, not a
 * reason to read a DB row — there is no DB row. We log it and return an empty
 * list rather than throwing, so the equip/chat/UI read paths that call this
 * directly degrade gracefully instead of failing mid-request.
 *
 * Items parsed from the vault have their `characterId` coerced to the lookup
 * ID — a wardrobe file scoped to one character's vault always belongs to that
 * character, and coercing keeps downstream consumers from tripping over a
 * hand-edited characterId that doesn't match.
 */
export async function getOverlaidWardrobeItems(
  characterId: string,
  options: WardrobeOverlayOptions = {},
): Promise<WardrobeItem[]> {
  const repos = getRepositories();
  const character = await repos.characters.findByIdRaw(characterId);
  if (!character) {
    logger.debug('getOverlaidWardrobeItems: character not found; returning empty wardrobe', {
      characterId,
    });
    return [];
  }
  if (!hasLinkedVault(character)) {
    logger.error(
      'getOverlaidWardrobeItems: character has no linked vault; wardrobe lives only in the vault, returning empty list',
      { characterId },
    );
    return [];
  }

  const mountPointId = character.characterDocumentMountPointId as string;
  const vault = await readCharacterVaultWardrobe(mountPointId, characterId);
  if (!vault) {
    // Null means the Wardrobe folder holds no items and there is no legacy
    // wardrobe.json — the ordinary state of a new character. A read that
    // fails throws, so this was an error logged on every turn for nothing.
    logger.debug('getOverlaidWardrobeItems: character vault has no wardrobe items', {
      characterId,
      mountPointId,
    });
    return [];
  }

  let items: WardrobeItem[] = vault.items.map((item) => ({
    ...item,
    characterId,
  }));
  if (!options.includeArchived) {
    items = items.filter((item) => !item.archivedAt);
  }

  return items;
}

/** Options for {@link projectVaultWardrobe}. */
export interface ProjectVaultWardrobeOptions {
  /**
   * The duplicate-id files from the read the caller just made
   * (`CharacterVaultWardrobe.duplicatePaths`). Omitted, the folder is read
   * again to find them, so no caller can sweep an operator's copy by accident.
   */
  duplicatePaths?: ReadonlySet<string>;
  /**
   * Each item's current file, by id, from the same read
   * (`CharacterVaultWardrobe.pathById`): an item keeps its current name, so
   * two items sharing a title never trade files. These files are also the only
   * ones a projection may sweep or write over: a garment that the read did not
   * see stays where it is. Omitted, it comes from the read that finds the
   * duplicates (or that read is made for it).
   */
  pathById?: ReadonlyMap<string, string>;
  /** The items that are as that read had them, by the very objects. */
  asRead?: ReadonlySet<WardrobeItem>;
  /** The files of items that are being deleted. */
  removing?: ReadonlySet<string>;
  /** Ask all that the projection asks, and write nothing. */
  checkOnly?: boolean;
}

/**
 * Project an authoritative wardrobe-item list into the vault's `Wardrobe/`
 * folder — each item at `Wardrobe/<folder>/<title>.md` — deleting any stale legacy `wardrobe.json` so the new format is the
 * single source on disk. Composite items emit their `componentItems:` slug
 * arrays via the slug map built here. Shared between the per-write vault
 * writers (`wardrobe-writes.ts`) and the one-time startup refresh so they all
 * produce the same on-disk shape.
 *
 * The retired `Outfits/` folder is intentionally not touched — pre-rework
 * preset files left on disk are removed by a separate database-side
 * migration, not by every wardrobe write.
 *
 * Answers the files it was to remove and could not, the legacy one included.
 */
export function projectVaultWardrobe(
  mountPointId: string,
  characterId: string,
  items: readonly WardrobeItem[],
  opts: ProjectVaultWardrobeOptions = {},
): Promise<ProjectionResult> {
  // The legacy file goes only with the files that took its place.
  return asOneChange(() => writeVaultWardrobe(mountPointId, characterId, items, opts));
}

async function writeVaultWardrobe(
  mountPointId: string,
  characterId: string,
  items: readonly WardrobeItem[],
  opts: ProjectVaultWardrobeOptions,
): Promise<ProjectionResult> {
  const slugByItemId = buildSlugByItemIdMap(items);
  // Files that lose an id to another file are the operator's (a Scriptorium
  // copy): never swept, and each keeps its own path, so nothing is written
  // over it (`ownsFile`). A caller that just read the folder passes them; otherwise read.
  const read = opts.duplicatePaths && opts.pathById
    ? null
    : await readCharacterVaultWardrobe(mountPointId, characterId);
  const duplicatePaths: ReadonlySet<string> = opts.duplicatePaths ?? read?.duplicatePaths ?? new Set<string>();
  const pathById: ReadonlyMap<string, string> = opts.pathById ?? read?.pathById ?? new Map<string, string>();
  if (duplicatePaths.size > 0) {
    logger.debug('Wardrobe projection leaving duplicate-id files alone', {
      characterId,
      mountPointId,
      paths: Array.from(duplicatePaths),
      context: 'wardrobe',
    });
  }

  const scannedPaths = new Set(pathById.values());
  const result = await projectArrayIntoVaultFolder(
    mountPointId,
    CHARACTER_WARDROBE_FOLDER,
    items,
    (item) => ({
      // The folder is the path: an item filed in `Formal/Evening` is written
      // to `Wardrobe/Formal/Evening/<title>.md`, and a moved item is written
      // at its new path while the sweep removes the old one.
      fileName: wardrobeItemFileName(item),
      content: buildWardrobeItemFile(item, slugByItemId),
    }),
    characterId,
    {
      // The dressing-instructions file is not a garment: the sweep must never
      // delete it, and an item titled "Instructions" must land on a suffix.
      preserveFileNames: [WARDROBE_INSTRUCTIONS_FILENAME],
      // Subfolders are the operator's filing; `images/` holds item pictures
      // and is never swept.
      recursive: { excludeSubfolders: WARDROBE_RESERVED_FOLDER_SEGMENTS },
      // Only item files are the wardrobe's to sweep: a note, or a file that
      // doesn't parse as an item, kept under `Wardrobe/` (at any depth) is
      // left exactly where the operator put it.
      // A duplicate-id file is skipped by the reader and kept here, and so is
      // a garment that is not in the read the items came from.
      ownsFile: (doc) => {
        if (!isWardrobeItemDocument(doc) || duplicatePaths.has(doc.relativePath)) return false;
        if (scannedPaths.has(doc.relativePath)) return true;
        logger.warn('Wardrobe projection leaving a garment alone that its scan did not see', {
          characterId, mountPointId, relativePath: doc.relativePath, scanned: scannedPaths.size, context: 'wardrobe',
        });
        return false;
      },
      // Two items sharing a title keep their own files on every write.
      currentPathOf: (item) => pathById.get(item.id),
      asRead: opts.asRead,
      removing: opts.removing,
      checkOnly: opts.checkOnly,
    },
  );
  if (opts.checkOnly) return result;

  // The legacy single-JSON file is always cleaned up after a successful
  // projection so it can't drift back to authoritative-on-read.
  try {
    await besideToolCall(() => deleteDatabaseDocument(mountPointId, CHARACTER_WARDROBE_JSON_PATH));
  } catch (err) {
    if (!(err instanceof DatabaseStoreError && err.code === 'NOT_FOUND')) {
      logger.warn('Failed to delete legacy wardrobe.json after folder projection', {
        characterId,
        mountPointId,
        error: getErrorMessage(err),
      });
      result.notRemoved.push({ relativePath: CHARACTER_WARDROBE_JSON_PATH, error: err });
    }
  }
  return result;
}
