/**
 * The slot handlers a `qt-outfit-composer` takes, built once from the pure
 * gestures in `lib/wardrobe/staged-live-outfits.ts`: the port of
 * `components/wardrobe/hooks/useComposerHandlers.ts`. Every staging surface
 * passes its own `apply` (where a gesture lands) and shares the rest, so
 * wearing, layering and removing behave the same everywhere.
 */

import type { WardrobeItem, WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type { EquippedBundle } from '@/lib/wardrobe/group-equipped';
import {
  breakApartBundleGesture,
  clearSlotGesture,
  removeFromSlotGesture,
  takeOffBundleGesture,
  wearGesture,
  type StagedGesture,
} from '@/lib/wardrobe/staged-live-outfits';

export interface ComposerHandlers {
  /**
   * Wear an item. It lands in every slot it covers, so `slot` names where the
   * gesture started, not where the item goes; the outfit pull-down uses it too.
   */
  addToSlot: (slot: WardrobeItemType, itemId: string) => void;
  removeFromSlot: (slot: WardrobeItemType, itemId: string) => void;
  clearSlot: (slot: WardrobeItemType) => void;
  takeOffBundle: (bundle: EquippedBundle) => void;
  breakApartBundle: (bundle: EquippedBundle) => void;
}

export interface ComposerHandlersOptions {
  itemsById: () => ReadonlyMap<string, WardrobeItem>;
  /** Land a gesture on this surface's slots (and its worn-bundle claims). */
  apply: (gesture: StagedGesture) => void;
  /** Refuse to put an item on (an archived one). Returns true to refuse; the guard says why itself. */
  refuse?: (item: WardrobeItem) => boolean;
}

export function composerHandlers({ itemsById, apply, refuse }: ComposerHandlersOptions): ComposerHandlers {
  return {
    addToSlot: (slot, itemId) => {
      const item = itemsById().get(itemId);
      if (item && refuse?.(item)) return;
      apply(wearGesture(slot, itemId, itemsById()));
    },
    removeFromSlot: (slot, itemId) => apply(removeFromSlotGesture(slot, itemId)),
    clearSlot: (slot) => apply(clearSlotGesture(slot)),
    takeOffBundle: (bundle) => apply(takeOffBundleGesture(bundle)),
    breakApartBundle: (bundle) => apply(breakApartBundleGesture(bundle, itemsById())),
  };
}
