/**
 * What the wardrobe wizards' review pane holds: each proposed piece and the
 * outfit card as the operator has them, and what that means for the import.
 * Pure; shared by the React review pane and the Angular one.
 *
 * @module lib/ui/wardrobe/proposal-review
 */

import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types'
import { MIN_OUTFIT_PIECES, type ProposedOutfit, type ProposedWardrobeItem } from '@/lib/wardrobe/proposal/types'

/** A proposed piece under review. */
export interface ReviewItem extends ProposedWardrobeItem {
  selected: boolean
}

/** The outfit card's state. */
export interface OutfitDraft extends ProposedOutfit {
  enabled: boolean
  /** Composite equip behaviour — on by default, since this is a whole look. */
  replace: boolean
}

/** An existing piece the outfit may also include. */
export interface ReusedPiece {
  id: string
  title: string
  types: WardrobeItemType[]
  selected: boolean
}

export const EMPTY_OUTFIT: OutfitDraft = {
  enabled: false,
  title: '',
  description: '',
  appropriateness: '',
  replace: true,
}

/** Proposed pieces as review state: everything selected, a cue always present. */
export function toReviewItems(items: readonly ProposedWardrobeItem[]): ReviewItem[] {
  return items.map((item) => ({ ...item, imagePrompt: item.imagePrompt ?? '', selected: true }))
}

/** The outfit card for a fresh proposal: ticked and filled when the model named one. */
export function toOutfitDraft(outfit: ProposedOutfit | null, pieceCount: number): OutfitDraft {
  return outfit && pieceCount >= MIN_OUTFIT_PIECES ? { ...EMPTY_OUTFIT, ...outfit, enabled: true } : EMPTY_OUTFIT
}

/** What the review state means for the import button and the import itself. */
export function summarizeReview(
  items: readonly ReviewItem[],
  outfit: OutfitDraft,
  reused: readonly ReusedPiece[] = [],
) {
  const selectedCount = items.filter((i) => i.selected).length
  const reusedCount = reused.filter((r) => r.selected).length
  // An outfit needs something new in it, and two pieces all told.
  const outfitAvailable = selectedCount >= 1 && selectedCount + reusedCount >= MIN_OUTFIT_PIECES
  const willCreateOutfit = outfitAvailable && outfit.enabled
  return {
    selectedCount,
    reusedCount,
    outfitAvailable,
    willCreateOutfit,
    outfitTitleMissing: willCreateOutfit && outfit.title.trim().length === 0,
  }
}
