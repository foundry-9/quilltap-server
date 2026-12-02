/**
 * A whole fitting committed at once — the body of the chat's `set_all` equip
 * (the dialog's Done / "Wear this fitting") and of a disguise's outfit going
 * on (`lib/disguises/wear.ts`). One function, so both refuse the same things
 * and land through the same `commitEquippedOutfit`.
 *
 * The caller notifies the change (`notifyWardrobeChanged`) once it lands.
 *
 * @module wardrobe/fitting
 */

import { logger } from '@/lib/logger';
import type { EquipSource } from '@/lib/database/repositories/wardrobe-wear.repository';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { isComposite, makeEmptyEquippedSlots, WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { WearablePool } from '@/lib/wardrobe/pool';
import { wearItemIntoSlots, wornBundlesFor, type WornBundle } from '@/lib/wardrobe/slot-ops';
import { resolveWearable } from '@/lib/wardrobe/wear-ops';
import { newlyWornArchivedItems, wearRefusal } from '@/lib/wardrobe/wearable';

export type FittingOutcome =
  | { ok: true; slots: EquippedSlots }
  | { ok: false; reason: 'unavailable' | 'archived'; message: string };

/**
 * Turn claimed `wornBundleIds` into the ledger's composite credit. Ids the
 * character cannot reach, and items that are not composites, are dropped;
 * each survivor is expanded to its leaves over the pool.
 */
export function resolveWornBundles(pool: WearablePool, wornBundleIds: readonly string[]): WornBundle[] {
  const ids = Array.from(new Set(wornBundleIds));
  if (ids.length === 0) return [];
  const result = pool
    .getMany(ids)
    .filter(isComposite)
    .flatMap((bundle) => wornBundlesFor(bundle, pool.byId));
  if (result.length !== ids.length) {
    logger.debug('[Fitting] Some claimed worn bundles were not credited', {
      characterId: pool.characterId,
      claimed: ids.length,
      resolved: result.length,
      context: 'wardrobe',
    });
  }
  return result;
}

/**
 * Commit a whole fitting. Every id must be something the character can reach,
 * and none may be an archived item being newly put on.
 */
export async function commitFitting(
  repos: Pick<RepositoryContainer, 'chats' | 'wardrobeWear'>,
  input: {
    chatId: string;
    pool: WearablePool;
    slots: EquippedSlots;
    wornBundleIds?: readonly string[];
    source: EquipSource;
  },
): Promise<FittingOutcome> {
  const { chatId, pool, slots } = input;
  const characterId = pool.characterId;
  const allIds = Array.from(new Set(WARDROBE_SLOT_TYPES.flatMap((key) => slots[key])));
  const found = pool.getMany(allIds);
  if (found.length !== allIds.length) {
    const foundIds = new Set(found.map((i) => i.id));
    const missing = allIds.find((id) => !foundIds.has(id));
    return { ok: false, reason: 'unavailable', message: `Wardrobe item ${missing} not available to this character` };
  }
  const current = await repos.chats.getEquippedOutfitForCharacter(chatId, characterId);
  const archived = newlyWornArchivedItems(found, current);
  if (archived.length > 0) {
    logger.info('[Fitting] Refused a fitting that puts on an archived item', {
      chatId, characterId, itemIds: archived.map((i) => i.id), context: 'wardrobe',
    });
    return { ok: false, reason: 'archived', message: wearRefusal(archived[0])! };
  }
  const wornBundles = resolveWornBundles(pool, input.wornBundleIds ?? []);
  await repos.wardrobeWear.commitEquippedOutfit({
    chatId,
    characterId,
    nextSlots: slots,
    wornBundles,
    source: input.source,
  });
  logger.info('[Fitting] Equipped outfit replaced', {
    chatId, characterId, wornBundleCount: wornBundles.length, source: input.source, context: 'wardrobe',
  });
  return { ok: true, slots };
}

/**
 * One fitting composed from nothing out of wardrobe references (ids or
 * titles), resolved in the wearer's pool. A reference that does not resolve,
 * or names an archived item, is skipped and reported — never fatal. Pure.
 */
export function composeFittingFromRefs(
  pool: WearablePool,
  refs: readonly string[],
): { slots: EquippedSlots; skipped: string[] } {
  let slots = makeEmptyEquippedSlots();
  const skipped: string[] = [];
  for (const ref of refs) {
    const resolved = resolveWearable(pool, { itemId: ref, itemTitle: ref }, 'wear');
    if (!resolved.ok) {
      skipped.push(ref);
      continue;
    }
    slots = wearItemIntoSlots(slots, resolved.item, pool.byId);
  }
  return { slots, skipped };
}
