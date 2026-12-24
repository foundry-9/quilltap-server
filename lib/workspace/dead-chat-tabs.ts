/**
 * Which restored tabs belong to a chat that no longer exists (#663): the pure
 * half of `DeadChatTabs`.
 *
 * @module lib/workspace/dead-chat-tabs
 */

import type { WorkspaceTab } from './types'

const CHAT_TAB_KINDS = new Set(['salon', 'terminal', 'document'])
const MAX_CHECKED = 200

/** The chat a restored tab belongs to, if it is a chat tab. */
export function chatIdOfTab(tab: WorkspaceTab): string | null {
  if (!CHAT_TAB_KINDS.has(tab.kind)) return null
  const chatId = (tab.payload as { chatId?: unknown } | undefined)?.chatId
  return typeof chatId === 'string' && chatId ? chatId : null
}

/** The chats the restored tabs name, to ask the server about. */
export function restoredChatIds(restored: readonly WorkspaceTab[] | null): string[] {
  const ids = new Set<string>()
  for (const tab of restored ?? []) {
    const id = chatIdOfTab(tab)
    if (id) ids.add(id)
  }
  // The route answers at most 200 ids at a time; a layout with more chat
  // tabs than that is checked only in part, and `deadChatTabIds` leaves the
  // unchecked ones open.
  return [...ids].slice(0, MAX_CHECKED)
}

/** The address that answers which of `chatIds` exist. */
export function existingChatsUrl(chatIds: readonly string[]): string {
  return `/api/v1/chats?action=existing&ids=${encodeURIComponent(chatIds.join(','))}`
}

/**
 * The restored tabs to close, in order, given the server's answer for
 * {@link restoredChatIds}: the top of each chain first (a child tab goes with
 * its Salon tab), then any child left. A chat past the 200 asked about is not
 * known to be gone, so its tabs stay.
 */
export function deadChatTabIds(restored: readonly WorkspaceTab[] | null, existingIds: readonly string[]): string[] {
  const gone = new Set(restoredChatIds(restored))
  for (const id of existingIds) gone.delete(id)
  const out: string[] = []
  for (const tab of restored ?? []) {
    const chatId = chatIdOfTab(tab)
    // A child tab goes with its Salon tab; close only the top of each chain.
    if (chatId && gone.has(chatId) && !tab.parentTabId) out.push(tab.id)
  }
  for (const tab of restored ?? []) {
    const chatId = chatIdOfTab(tab)
    if (chatId && gone.has(chatId) && tab.parentTabId) out.push(tab.id)
  }
  return out
}
