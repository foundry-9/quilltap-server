/**
 * The search bar's and the search dialog's pure pieces: the labels and icons
 * of each result type, an option's DOM id, a match's date, a group's count,
 * the dialog's request URL and the modified-click test.
 *
 * Framework-free and client-safe.
 *
 * @module lib/ui/search
 */

import { SEARCH_PER_TYPE_PAGE, SEARCH_PER_TYPE_PREVIEW } from '@/lib/schemas/search.types'
import type { SearchGroup, SearchType, StoresNotSearched } from '@/lib/schemas/search.types'

// Type icons for display
export const TYPE_ICONS: Record<SearchType, string> = {
  chats: '💬',
  characters: '🎭',
  tags: '🏷️',
  memories: '🧠',
  messages: '📝',
  documents: '📄',
}

export const TYPE_LABELS: Record<SearchType, string> = {
  chats: 'Chat',
  characters: 'Character',
  tags: 'Tag',
  memories: 'Memory',
  messages: 'Message',
  documents: 'Document',
}

export const TYPE_LABELS_PLURAL: Record<SearchType, string> = {
  chats: 'Chats',
  characters: 'Characters',
  tags: 'Tags',
  memories: 'Memories',
  messages: 'Messages',
  documents: 'Documents',
}

/**
 * A stable DOM id for an option: the listbox's id plus the parts that name
 * the row, with anything an id should not hold replaced.
 */
export function searchOptionId(listboxId: string, ...parts: string[]): string {
  return [listboxId, ...parts].join('-').replace(/[^A-Za-z0-9_:-]/g, '_')
}

/** When a match was said: a short date and time, or nothing for a date that cannot be read. */
export function formatWhen(createdAt: string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * The URL for one page of the dialog's search. With several types it asks for
 * each type's best few, one request; with one type it pages that type.
 */
export function searchUrl(query: string, types: SearchType[], offset: number): string {
  const base = `/api/v1/ui/search?q=${encodeURIComponent(query)}&types=${types.join(',')}`
  return types.length === 1
    ? `${base}&perType=${SEARCH_PER_TYPE_PAGE}&offset=${offset}`
    : `${base}&perType=${SEARCH_PER_TYPE_PREVIEW}`
}

/** True when the click should be left to the browser (new tab / new window). */
export function isModifiedClick(
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
}

/** How many matched, as text: `100+` when more matched than were read. */
export function matchCount(group: Pick<SearchGroup, 'total' | 'capped'>): string {
  return group.capped ? `${group.total}+` : String(group.total)
}

/** What to say beside results that leave some documents out; null when none are. */
export function notSearchedNote({ unreadStores, vaultsUnread }: StoresNotSearched): string | null {
  const said: string[] = []
  if (unreadStores) {
    said.push(unreadStores === 1
      ? 'One document store could not be read, and its shelves went unsearched.'
      : `${unreadStores} document stores could not be read, and their shelves went unsearched.`)
  }
  if (vaultsUnread) said.push("The characters' vaults could not be told apart, and none of them was searched.")
  return said.length > 0 ? said.join(' ') : null
}

/** Whether a result list holds an option. */
export function resultListHasOptions(conversationMatches: number, groups: number): boolean {
  return conversationMatches > 0 || groups > 0
}
