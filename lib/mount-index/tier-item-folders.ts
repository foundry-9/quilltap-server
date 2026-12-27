/**
 * The item folders an owned store keeps, as one list.
 *
 * A character's vault, a project's or group's official store and Quilltap
 * General each keep their records of a kind under a folder of a fixed name:
 * `Atlas/`, `Wardrobe/`, `Inventory/`, `Disguises/`, `Mail/`, `Scenarios/`.
 * Code that must know "is this path a family's own" asks here, so that a rule
 * about them is the same rule everywhere: Search & Replace files what is under
 * one in its own class, and a conversion does not make one the album (#1164).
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
import { CHARACTER_WARDROBE_FOLDER } from './character-vault';
import { SCENARIOS_FOLDER } from './scenarios-common';
import { foldStorePath } from './store-path-fold';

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

/**
 * The family whose folder a store path is, or lies under, by the store's own
 * fold; null for any other path. `Atlas`, `atlas/Old Town.md` and
 * `Atlas/images/x.png` are all the Atlas's.
 */
export function itemFolderFamilyOf(relativePath: string): ItemFolderFamily | null {
  const first = relativePath.replace(/\\/g, '/').split('/').find((segment) => segment !== '' && segment !== '.');
  return first === undefined ? null : FAMILY_OF_FOLDER.get(foldStorePath(first)) ?? null;
}
