/**
 * Where a chat's document and terminal tabs go, and which one is already
 * there. Shared by the React Salon and the Angular one.
 *
 * @module lib/workspace/child-tabs
 */

import type { PaneId, TabKind, WorkspaceState, WorkspaceTab } from './types'
import { paneOfTab, tabIdentity } from './workspace-reducer'

/** The id of an open tab with the same identity as `kind` + `payload`, or null. */
export function findTabByIdentity(tabs: Record<string, WorkspaceTab>, kind: TabKind, payload: unknown): string | null {
  const identity = tabIdentity({ kind, payload })
  return Object.values(tabs).find((t) => tabIdentity(t) === identity)?.id ?? null
}

/**
 * The pane a chat's new document tab opens in: the one opposite the chat's.
 * An unsplit workspace has the chat on the left, so the document opens on the
 * right, which splits it. A chat tab not found in either pane counts as left.
 */
export function documentPaneFor(state: WorkspaceState, chatTabId: string): PaneId {
  return paneOfTab(state, chatTabId) === 'right' ? 'left' : 'right'
}
