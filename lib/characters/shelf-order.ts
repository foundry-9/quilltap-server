/**
 * The order the Aurora shelf shows its characters in.
 *
 * Moved from `app/aurora/AuroraView.tsx` (5.0 port, L10), where it was the
 * comparator of the list's sort. Browser-safe.
 *
 * @module lib/characters/shelf-order
 */

import type { CharacterListRow } from '@/lib/api/contract/responses/characters'
import { compareTitles } from '@/lib/utils/title-sort'

export type ShelfCharacter = Pick<CharacterListRow, 'name' | 'npc' | 'isFavorite' | '_count' | 'archivedAt'>

export function compareForShelf(a: ShelfCharacter, b: ShelfCharacter): number {
  // 0. Archived characters at the very end of the shelf
  const aArchived = Boolean(a.archivedAt)
  const bArchived = Boolean(b.archivedAt)
  if (aArchived !== bArchived) {
    return aArchived ? 1 : -1
  }
  // 1. NPCs last
  if (a.npc !== b.npc) {
    return a.npc ? 1 : -1
  }
  // 2. Favorites first
  if (a.isFavorite !== b.isFavorite) {
    return a.isFavorite ? -1 : 1
  }
  // 3. Then by chat count (descending)
  if (a._count.chats !== b._count.chats) {
    return b._count.chats - a._count.chats
  }
  // 4. Then alphabetically by name (case-insensitive)
  return compareTitles(a.name, b.name)
}
