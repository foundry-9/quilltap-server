/**
 * The item editor's component picker: what may be bundled, and the slot groups
 * it is listed under. Pure.
 *
 * @module lib/ui/wardrobe/component-candidates
 */

import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES, type WardrobeItemType } from '@/lib/schemas/wardrobe.types'
import type { WardrobeOrigin } from '@/lib/wardrobe/wardrobe-container'

/** A wardrobe item summary shape used by the components multi-select. */
export interface CandidateItem {
  id: string
  title: string
  types: WardrobeItemType[]
  componentItemIds: string[]
  /**
   * Where a borrowed candidate hangs, as its collection read reported it.
   * Null for an item that lives in the wardrobe being edited (and for one that
   * arrived without an origin) — those get no chip.
   */
  origin: WardrobeOrigin | null
  /** The operator's star: starred candidates lead their group. */
  starred?: boolean
  /** Archived: still resolves a composite's slots, but can't be newly bundled. */
  archived?: boolean
}

export type CandidateGroup = WardrobeItemType | 'multi'

export const GROUP_LABEL: Record<CandidateGroup, string> = {
  ...(Object.fromEntries(
    WARDROBE_SLOT_TYPES.map((slot) => [slot, WARDROBE_SLOT_META[slot].groupLabel]),
  ) as Record<WardrobeItemType, string>),
  multi: 'Multi-slot',
}

/** Slot groups in canonical order; the multi-slot catch-all always sits last. */
export const GROUP_ORDER: CandidateGroup[] = [...WARDROBE_SLOT_TYPES, 'multi']

export function getCandidateGroup(c: CandidateItem): CandidateGroup {
  if (c.types.length > 1) return 'multi'
  return (c.types[0] as CandidateGroup) ?? 'multi'
}
