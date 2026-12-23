/**
 * The outfit summary's shape, as types alone, so browser code can name it
 * without the server-only `outfit-summary.ts`, which re-exports it.
 *
 * @module wardrobe/outfit-summary.types
 */

import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types'

export type OutfitSummaryEntry = { itemId: string; title: string }
export type OutfitSummary = Record<string, Record<WardrobeItemType, OutfitSummaryEntry[]>>
