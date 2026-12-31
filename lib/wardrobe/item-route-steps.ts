/**
 * The steps every wardrobe item endpoint (character, General, project,
 * group) performs around its write (the archive flag is `updateItem`'s, in
 * `item-mutations.ts`):
 *
 *   - PUT: refuse an `imageFileId` that is not one of the item's own pictures
 *     (`imageChoiceError`);
 *   - DELETE: once the item's file is gone, scrub equipped references to it
 *     from every chat and drop its wear-ledger rows — logging (never failing)
 *     when either clean-up hiccups — and drop its pictures
 *     (`cleanupItemImages`, re-exported here).
 *
 * Server-only (logs through the app logger).
 *
 * @module lib/wardrobe/item-route-steps
 */

import { logger } from '@/lib/logger';
import {
  ForeignWardrobeImageError,
  assertItemImageChoice,
  cleanupItemImages,
} from '@/lib/wardrobe/item-images';
import { getErrorMessage } from '@/lib/error-utils';

export { cleanupItemImages };

/**
 * The 400 message for a PUT whose `imageFileId` names a file that is not one
 * of the item's own pictures, or null when the choice is fine (or absent).
 */
export async function imageChoiceError(
  repos: Parameters<typeof assertItemImageChoice>[0],
  itemId: string,
  imageFileId: string | null | undefined,
  /** What the item stores now: sending it back unchanged is always accepted. */
  stored?: string | null,
): Promise<string | null> {
  try {
    await assertItemImageChoice(repos, itemId, imageFileId, stored);
    return null;
  } catch (error) {
    if (error instanceof ForeignWardrobeImageError) {
      logger.info('[WardrobeItem] Refused an imageFileId that is not the item\'s own', { itemId, imageFileId });
      return 'imageFileId must name one of this item\'s own pictures';
    }
    throw error;
  }
}

/**
 * Remove `itemId` from every chat's equipped slots, and drop its wear-ledger
 * rows (`wardrobe_wear_stats`), once its file is gone and never before: a delete
 * that fails must leave it worn and counted.
 * Composite items that still reference the id in `componentItemIds` are left
 * alone on purpose: `expandComposites` tolerates unknown ids. Likewise a
 * composite's deletion drops only its own ledger rows, never its components'.
 * A failure in either step is logged under `logTag` with `meta`, and the item is
 * deleted all the same. Both steps may be run again. What they left names an item
 * that is in no tier: whoever reads the slots passes over it.
 */
export async function cleanupEquippedRefs(
  repos: {
    chats: { removeEquippedItemFromAllChats(itemId: string): Promise<unknown> };
    wardrobeWear: { deleteByItemIds(itemIds: string[]): Promise<unknown> };
  },
  itemId: string,
  logTag: string,
  meta: Record<string, unknown>,
): Promise<void> {
  try {
    await repos.chats.removeEquippedItemFromAllChats(itemId);
  } catch (cleanupError) {
    logger.warn(`${logTag} The item is deleted, but some chats may still name it as worn`, {
      ...meta,
      cleanupError: getErrorMessage(cleanupError),
    });
  }

  try {
    await repos.wardrobeWear.deleteByItemIds([itemId]);
    logger.debug(`${logTag} Dropped wear-ledger rows for deleted item`, { ...meta, itemId });
  } catch (ledgerError) {
    logger.warn(`${logTag} The item is deleted, but its wear-ledger rows could not be dropped`, {
      ...meta,
      ledgerError: getErrorMessage(ledgerError),
    });
  }
}
