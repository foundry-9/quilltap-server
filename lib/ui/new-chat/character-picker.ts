/**
 * The New Chat cast picker's list: who it shows, in what order, and how tall
 * it is. Shared by both UIs; moved from
 * `components/new-chat/CharacterPickerPanel.tsx` (5.0 port, L2).
 *
 * Pure and client-safe.
 *
 * @module lib/ui/new-chat/character-picker
 */

import { compareTitles } from '@/lib/utils/title-sort'

import type { Character } from './types'

const ROW_HEIGHT_PX = 80

/**
 * The list's height. At least 3 rows, at least as many as the user has
 * starred, and never fewer than the number currently selected (so the list
 * auto-grows as you pick characters).
 */
export function pickerListHeightPx(characters: readonly Character[], selectedCount: number): number {
  const starredCount = characters.filter((c) => c.isFavorite).length
  return Math.max(starredCount, 3, selectedCount) * ROW_HEIGHT_PX
}

/**
 * The characters whose name or title holds the query, starred first, then the
 * ones the operator plays, then the most chatted with, then by name and title.
 */
export function pickerCharacters(characters: readonly Character[], searchQuery: string): Character[] {
  let result: readonly Character[] = characters
  if (searchQuery.trim()) {
    const q = searchQuery.toLowerCase()
    result = result.filter(
      (c) => c.name.toLowerCase().includes(q) || (c.title?.toLowerCase().includes(q) ?? false)
    )
  }
  return [...result].sort((a, b) => {
    const aFav = a.isFavorite ? 1 : 0
    const bFav = b.isFavorite ? 1 : 0
    if (bFav !== aFav) return bFav - aFav
    const aUser = a.controlledBy === 'user' ? 1 : 0
    const bUser = b.controlledBy === 'user' ? 1 : 0
    if (bUser !== aUser) return bUser - aUser
    const aCount = a._count?.chats ?? 0
    const bCount = b._count?.chats ?? 0
    if (bCount !== aCount) return bCount - aCount
    const nameCmp = compareTitles(a.name, b.name)
    if (nameCmp !== 0) return nameCmp
    const aTitle = a.title?.toLowerCase() ?? ''
    const bTitle = b.title?.toLowerCase() ?? ''
    return aTitle.localeCompare(bTitle)
  })
}
