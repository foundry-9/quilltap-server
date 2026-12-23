/**
 * One character's outfit timeline in a chat, as `?action=wardrobe-history`
 * answers it. Client-safe; shared by both UIs.
 *
 * @module lib/ui/wardrobe/outfit-history
 */

import { WARDROBE_SLOT_TYPES, type WardrobeItemType } from '@/lib/schemas/wardrobe.types'

export interface OutfitHistorySlotItem {
  itemId: string
  title: string | null
  archived: boolean
  missing: boolean
}

export interface OutfitHistoryEntry {
  index: number
  at: string
  source: string
  actorCharacterId: string | null
  actorName: string | null
  /** Pascal entries: the custom tool that made the change. */
  actorToolName: string | null
  changedBy: string
  isCurrent: boolean
  summary: string
  slots: Record<WardrobeItemType, OutfitHistorySlotItem[]>
}

export interface OutfitHistoryResponse {
  currentIndex: number | null
  entries: OutfitHistoryEntry[]
}

/** The ids in an entry that Wear again will leave off. */
export function staleCount(entry: OutfitHistoryEntry): number {
  const ids = new Set<string>()
  for (const slot of WARDROBE_SLOT_TYPES) {
    for (const item of entry.slots[slot] ?? []) {
      if (item.archived || item.missing) ids.add(item.itemId)
    }
  }
  return ids.size
}
