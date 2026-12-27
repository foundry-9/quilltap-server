/**
 * The folders an owned store keeps under fixed names, as one list.
 *
 * A character's vault, a project's or group's official store and Quilltap
 * General each keep their records of a kind under a folder of a fixed name:
 * `Atlas/`, `Wardrobe/`, `Inventory/`, `Disguises/`, `Mail/`, `Scenarios/`.
 * Code that must know "is this path a family's own" asks here, so that a rule
 * about them is the same rule everywhere: Search & Replace files what is under
 * one in its own class, and a conversion does not make one the album (#1164).
 *
 * Beside them an owned store keeps code and state under two more fixed names,
 * `Tools/` (custom tools and presets) and `Themes/` (theme drafts), which
 * Search & Replace leaves alone and a conversion does not move either
 * ({@link isStateFolderPath}, {@link fixedFolderOf}).
 *
 * The names mean this only in an owned store (`classifyMount`). In a store of
 * the operator's own, `Mail/` is a folder like any other, and the caller says so
 * by not asking.
 *
 * @module lib/mount-index/tier-item-folders
 */

import { ATLAS_FOLDER } from '@/lib/atlas/folders';
import { DISGUISES_FOLDER } from '@/lib/disguises/folders';
import { INVENTORY_FOLDER } from '@/lib/inventory/folders';
import { MAIL_FOLDER } from '@/lib/post-office/mailbox';
import { THEME_DRAFTS_FOLDER } from '@/lib/themes/drafts/folder';
import { CHARACTER_WARDROBE_FOLDER } from './character-vault';
import { SCENARIOS_FOLDER } from './scenarios-common';
import { foldStorePath } from './store-path-fold';
import { TOOLS_FOLDER } from './tools-folder';

/** A family of records kept under a folder of its own. */
export type ItemFolderFamily = 'atlas' | 'wardrobe' | 'inventory' | 'disguises' | 'mail' | 'scenarios';

const FAMILY_OF_FOLDER: ReadonlyMap<string, ItemFolderFamily> = new Map<string, ItemFolderFamily>([
  [foldStorePath(ATLAS_FOLDER), 'atlas'],
  [foldStorePath(CHARACTER_WARDROBE_FOLDER), 'wardrobe'],
  [foldStorePath(INVENTORY_FOLDER), 'inventory'],
  [foldStorePath(DISGUISES_FOLDER), 'disguises'],
  [foldStorePath(MAIL_FOLDER), 'mail'],
  [foldStorePath(SCENARIOS_FOLDER), 'scenarios'],
]);

/** The folders of code and state, which are never prose and never an album. */
const STATE_FOLDERS: ReadonlySet<string> = new Set([TOOLS_FOLDER, THEME_DRAFTS_FOLDER].map(foldStorePath));

/** The first part of a store path, folded; undefined for the root. */
function firstSegment(relativePath: string): string | undefined {
  const first = relativePath.replace(/\\/g, '/').split('/').find((segment) => segment !== '' && segment !== '.');
  return first === undefined ? undefined : foldStorePath(first);
}

/**
 * The family whose folder a store path is, or lies under, by the store's own
 * fold; null for any other path. `Atlas`, `atlas/Old Town.md` and
 * `Atlas/images/x.png` are all the Atlas's.
 */
export function itemFolderFamilyOf(relativePath: string): ItemFolderFamily | null {
  const first = firstSegment(relativePath);
  return first === undefined ? null : FAMILY_OF_FOLDER.get(first) ?? null;
}

/** Whether a store path is, or lies under, `Tools/` or `Themes/`. */
export function isStateFolderPath(relativePath: string): boolean {
  const first = firstSegment(relativePath);
  return first !== undefined && STATE_FOLDERS.has(first);
}

/**
 * The fixed folder of an owned store that a path is, or lies under: a family's
 * name, or `state` for `Tools/` and `Themes/`; null for any other path. What is
 * under one is read from there by name, so code that would move or rename a
 * folder of an owned store asks this first.
 */
export function fixedFolderOf(relativePath: string): ItemFolderFamily | 'state' | null {
  return itemFolderFamilyOf(relativePath) ?? (isStateFolderPath(relativePath) ? 'state' : null);
}
