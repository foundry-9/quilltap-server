/**
 * Composed outfits — the pool split the composer UI runs on.
 *
 * A wardrobe item is either a **garment** (a leaf: a shirt, a pair of boots,
 * or a dress covering `["top","bottom"]` — multi-slot, but still one thing you
 * put on) or a **composed outfit** (a composite: an item assembled out of
 * other items via `componentItemIds`). The distinction is `isComposite`, and this
 * module is only the sorted selection built on top of it.
 *
 * The composer surfaces the two differently: outfits hang off the single
 * "Wear an outfit" pull-down at the top, garments fill the per-slot pickers.
 * Without that split every bundle appeared once per slot it covered, three
 * rows deep, crowding out the garments actually meant for the slot.
 *
 * @module wardrobe/composed-outfits
 */

import { isComposite } from '@/lib/schemas/wardrobe.types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { compareStarredFirst } from '@/lib/mount-index/item-rules';
import { compareTitles } from '@/lib/utils/title-sort';

/**
 * The composed outfits in a wearable pool for the pull-down: starred ones
 * first, then by title.
 *
 * Every composite qualifies, single-slot ones included — the slot pickers no
 * longer offer them, so this list is their only way onto a character.
 * Archived items are already gone from the pool the composer is handed (the
 * pool's `wearable()`, `lib/wardrobe/pool.ts`); nothing is re-filtered here.
 */
export function selectComposedOutfits<T extends WardrobeItem>(items: T[]): T[] {
  return items
    .filter((item) => isComposite(item))
    .sort((a, b) => compareStarredFirst(a, b) || compareTitles(a.title, b.title));
}

/**
 * The garments in a wearable pool — everything that isn't a composed outfit.
 * Order is the caller's; the slot pickers apply their own filtering.
 */
export function selectGarments<T extends WardrobeItem>(items: T[]): T[] {
  return items.filter((item) => !isComposite(item));
}
