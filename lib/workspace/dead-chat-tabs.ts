/**
 * What the server's answer about the workspace's chats means for its tabs:
 * which restored tabs belong to a chat that no longer exists (#663), and what
 * the others are called (#995). The pure half of `closeDeadChatTabs` and
 * `keepChatTabTitles`.
 *
 * @module lib/workspace/dead-chat-tabs
 */

import { entityTabTitle } from './tab-meta'
import type { WorkspaceTab } from './types'

const CHAT_TAB_KINDS = new Set(['salon', 'terminal', 'document'])
const MAX_CHECKED = 200

/** What `GET /api/v1/chats?action=existing` answers. */
export interface ExistingChatsAnswer {
  /** The asked ids that are chats. */
  ids: string[]
  /** Each of those chats' titles, by id. */
  titles: Record<string, string>
}

/** The chat a restored tab belongs to, if it is a chat tab. */
export function chatIdOfTab(tab: WorkspaceTab): string | null {
  if (!CHAT_TAB_KINDS.has(tab.kind)) return null
  const chatId = (tab.payload as { chatId?: unknown } | undefined)?.chatId
  return typeof chatId === 'string' && chatId ? chatId : null
}

/** The chats the given tabs name, to ask the server about. */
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

/** The address that answers which of `chatIds` exist, and their titles. */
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

/**
 * What the chat-named tabs among `tabs` should be called, given the chats'
 * titles by id. A document tab is named by its document, so it is left out, as
 * is a tab whose chat is not in the answer.
 */
export function chatTabTitles(
  tabs: readonly WorkspaceTab[],
  titles: Readonly<Record<string, string>>,
): { tabId: string; title: string }[] {
  const out: { tabId: string; title: string }[] = []
  for (const tab of tabs) {
    if (tab.kind !== 'salon' && tab.kind !== 'terminal') continue
    const chatId = chatIdOfTab(tab)
    if (!chatId || !Object.hasOwn(titles, chatId)) continue
    out.push({ tabId: tab.id, title: entityTabTitle(tab.kind, titles[chatId]) })
  }
  return out
}
