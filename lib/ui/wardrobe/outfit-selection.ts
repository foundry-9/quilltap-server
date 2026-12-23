/**
 * The outfit selector's shapes that the forms around it hold: one seat's
 * choice, and what a source chat's cast was wearing. Shared by both UIs;
 * moved from `components/wardrobe/outfit-selector.tsx` (5.0 port, L2).
 *
 * @module lib/ui/wardrobe/outfit-selection
 */

import type { EquippedSlots, OutfitSelectionMode, WardrobeItemType } from '@/lib/schemas/wardrobe.types'

/** The outfit chosen for one seat. */
export interface OutfitSelection {
  characterId: string
  mode: OutfitSelectionMode
  slots?: EquippedSlots
  /**
   * `manual` only: outfits (bundles) the composer put on — dissolved into
   * `slots` client-side — so the wear ledger can credit them as worn. Ids
   * only; the server validates and expands them.
   */
  wornBundleIds?: string[]
}

/**
 * Per-character per-slot summary of what was equipped at the end of a source
 * chat. Each slot is an array of resolved items (composites already expanded
 * server-side). Surfaced in the UI when the new chat is a "change of venue"
 * continuation.
 */
export type PreviousOutfitSummary = Record<
  string,
  Partial<Record<WardrobeItemType, Array<{ itemId: string; title: string }>>>
>
