/**
 * Quick-hide's rules and what it keeps in the browser: which tags are on its
 * menu, the stored keys, and what hides a thing or a chat. Shared by React's
 * `QuickHideProvider` and the Angular app's `QuickHide`.
 *
 * Client-safe.
 *
 * @module lib/ui/quick-hide
 */

import { conciergeStateUsesUncensoredRoute, type ConciergeState } from '@/lib/concierge/chat-override'
import type { PersistentStateCodec } from '@/lib/ui/persistent-state'

export interface QuickHideTag {
  id: string
  name: string
}

export const QUICK_HIDE_TAGS_KEY = 'quilltap.quickHide.activeTags'
export const QUICK_HIDE_DANGER_KEY = 'quilltap.quickHide.hideDangerous'
export const QUICK_HIDE_AUTONOMOUS_KEY = 'quilltap.quickHide.includeAutonomousRooms'
export const QUICK_HIDE_SALON_IMAGES_KEY = 'quilltap.quickHide.hideSalonImages'

/** The hidden tag ids, stored as a JSON array of strings. */
export const tagIdSetCodec: PersistentStateCodec<Set<string>> = {
  parse: (raw) => {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === 'string')) : undefined
  },
  serialize: (ids) => JSON.stringify(Array.from(ids)),
}

/** The tags marked for the quick-hide menu, from the shared tag list. */
export function toQuickHideTags(tags: Array<{ id: string; name: string; quickHide?: boolean }>): QuickHideTag[] {
  return tags.filter((tag) => Boolean(tag.quickHide)).map((tag) => ({ id: tag.id, name: tag.name }))
}

/** The stored selection without the tags that are no longer on the menu; the same set when nothing left it. */
export function pruneHiddenTags(hidden: Set<string>, menu: ReadonlyArray<{ id: string }>): Set<string> {
  const allowed = new Set(menu.map(tag => tag.id))
  const next = new Set([...hidden].filter(id => allowed.has(id)))
  return next.size === hidden.size ? hidden : next
}

/** Whether any of these tags is hidden. */
export function isHiddenByTags(
  hidden: ReadonlySet<string>,
  tagIds?: ReadonlyArray<string | null | undefined>,
): boolean {
  return !!tagIds && tagIds.some((id) => !!id && hidden.has(id))
}

/**
 * THE quick-hide rule for a chat, in one place. "Dangerous Chats" hides
 * whatever takes the uncensored route — an Unmoderated chat, whether the
 * Concierge or the operator put it there — never a Moderated or Locked chat
 * that merely carries the classifier's telemetry underneath.
 */
export function isChatHidden(
  chat: { characterTags?: ReadonlyArray<string | null | undefined>; conciergeState?: ConciergeState },
  hiding: { tagIds: ReadonlySet<string>; dangerousChats: boolean },
): boolean {
  if (isHiddenByTags(hiding.tagIds, chat.characterTags)) return true
  return hiding.dangerousChats && !!chat.conciergeState && conciergeStateUsesUncensoredRoute(chat.conciergeState)
}
