/**
 * A wardrobe item's wear history, as its route answers it. Shared by both UIs.
 *
 * @module lib/ui/wardrobe/wear-history.types
 */

import type { WardrobeWearHistory } from '@/lib/schemas/wardrobe-wear.types'

/** The `?action=wear-history` response. */
export interface WardrobeWearHistoryResponse {
  history: WardrobeWearHistory
  wearers: Array<{ characterId: string | null; name: string; avatarUrl: string | null }>
  lastWornChat: { id: string; title: string } | null
}
