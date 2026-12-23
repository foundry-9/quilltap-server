/**
 * What a `qtap://` link points at and which chat it belongs to, shared by the
 * React provider (`components/providers/qtap-link-provider.tsx`) and the
 * Angular one (`web/src/app/surfaces/qtap-links/`).
 */

import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri'
import type { WorkspaceState, WorkspaceTab } from '@/lib/workspace/types'
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer'

export type QtapTargetKind = 'document' | 'image' | 'other'

export interface QtapTargetResolution {
  exists: boolean
  kind: QtapTargetKind
  /**
   * The id of the store the address resolved into (null outside a document
   * store, or when nothing resolved). A link opens its document by this id, so
   * what it opens — and the tab it leaves behind — does not depend on the name
   * the address was written with.
   */
  mountPointId?: string | null
}

/** Where a link is rendered: its workspace tab (null outside the workspace). */
export interface QtapLinkOrigin {
  tabId: string | null
}

export function extractChatIdFromPath(pathname: string | null): string | null {
  if (!pathname) return null
  const match = pathname.match(/^\/salon\/([^/?#]+)/)
  return match ? decodeURIComponent(match[1]) : null
}

function getChatIdFromTab(tab: WorkspaceTab | undefined): string | null {
  if (!tab || !tab.payload || typeof tab.payload !== 'object') return null
  if (tab.kind !== 'salon' && tab.kind !== 'document' && tab.kind !== 'terminal') return null
  const chatId = (tab.payload as { chatId?: unknown }).chatId
  return typeof chatId === 'string' && chatId.length > 0 ? chatId : null
}

/**
 * The chat a qtap:// link belongs to — the tab it is rendered in, and nothing
 * else (#248). A link in a Salon (or its Document / Terminal pane, which render
 * inside the Salon's tab) resolves against that chat; a link anywhere else —
 * a files-browser preview, a help topic, the Almanack — belongs to no chat,
 * even when a Salon is open in the other pane. Without a tab id (a view
 * rendered outside any workspace tab) only the focused pane's active tab is
 * consulted; never "the first Salon in any pane".
 */
export function chatIdForLink(
  state: WorkspaceState | undefined,
  pathname: string | null,
  tabId: string | null | undefined,
): string | null {
  const fromPath = extractChatIdFromPath(pathname)
  if (fromPath) return fromPath
  if (!state) return null
  if (tabId) return getChatIdFromTab(state.tabs[tabId])
  return getChatIdFromTab(focusedActiveTab(state) ?? undefined)
}

/** A target the chat-less route can address (no `self`, no on-disk `project`). */
export function standaloneTarget(parts: QtapUriParts): { scope: 'document_store' | 'general'; mountPoint?: string; filePath: string } | null {
  if (parts.scope === 'project') return null
  if (parts.scope === 'document_store' && (!parts.mountPoint || parts.mountPoint.toLowerCase() === 'self')) return null
  return {
    scope: parts.scope === 'general' ? 'general' : 'document_store',
    ...(parts.mountPoint ? { mountPoint: parts.mountPoint } : {}),
    filePath: parts.path,
  }
}

export function buildQtapTargetUrl(chatId: string, parts: QtapUriParts): string {
  const params = new URLSearchParams({
    filePath: parts.path,
    scope: parts.scope,
  })
  if (parts.mountPoint) {
    params.set('mountPoint', parts.mountPoint)
  }
  return `/api/v1/chats/${encodeURIComponent(chatId)}/qtap-target?${params.toString()}`
}

export function basename(filePath: string): string {
  const parts = filePath.split('/')
  return parts[parts.length - 1] || filePath
}

/** What a live link's tooltip says it will do. */
export function qtapLinkTitle(kind: QtapTargetKind, href: string): string {
  return kind === 'image'
    ? `Open ${href} in the image viewer`
    : kind === 'document'
      ? `Open ${href} in Document Mode`
      : `Try to open ${href}`
}
