/**
 * The search bar's and the search dialog's pure pieces: the labels and icons
 * of each result type, an option's DOM id, a match's date, the dialog's
 * request URL and the modified-click test.
 *
 * Moved from `components/search/types.ts`, `components/search/use-result-navigation.ts`,
 * `components/search/conversation-matches.tsx`, `components/search/search-dialog.tsx`
 * and `lib/hooks/use-open-document-from-search.ts` (5.0 port, A6), so the
 * React search and the Angular one (`web/src/app/workspace/search/`) run the
 * same code. Framework-free and client-safe.
 *
 * @module lib/ui/search
 */

import { SEARCH_PER_TYPE_PAGE, SEARCH_PER_TYPE_PREVIEW } from '@/lib/schemas/search.types'
import type { SearchType } from '@/lib/schemas/search.types'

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

/**
 * The result list's role and name, spread on it only while it holds an option:
 * a listbox with no option has no valid children (ARIA), so an empty or
 * still-loading list is a plain container.
 */
export const RESULT_LIST_PROPS = { role: 'listbox', 'aria-label': 'Search results' } as const

/** Whether a result list holds an option. */
export function resultListHasOptions(conversationMatches: number, groups: number): boolean {
  return conversationMatches > 0 || groups > 0
}
