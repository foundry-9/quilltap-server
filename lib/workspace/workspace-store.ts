/**
 * What the two workspace stores share beyond the reducer: the React provider
 * (`components/providers/workspace-provider.tsx`) and the Angular service
 * (`web/src/app/workspace/workspace.service.ts`) both keep the layout in a
 * signal or reducer of their own, and take these constants, types and the
 * close cascade from here.
 *
 * @module lib/workspace/workspace-store
 */

import type { PaneId, TabKind, WorkspaceTab } from './types'

/** Stable id for the default home tab (home is a singleton). */
export const HOME_TAB_ID = 'home'

/** How long to wait after the last change before persisting. */
export const PERSIST_DEBOUNCE_MS = 250

/**
 * A tab's veto over a user-initiated close. Resolves `true` when the tab may
 * close, `false` to keep it open (the guard tells the user why). A guard may
 * do work first — a document tab saves its unsaved text before answering.
 */
export type TabCloseGuard = () => Promise<boolean>

export interface OpenTabOptions {
  pane?: PaneId
  focus?: boolean
  title?: string
  icon?: string
  parentTabId?: string
}

/**
 * Open (or focus an existing) tab. De-dupes by kind+chat identity. Returns
 * the resulting tab id (the existing one when de-duped).
 */
export type OpenTab = (kind: TabKind, payload?: unknown, opts?: OpenTabOptions) => string

/** The tabs a close of `id` takes: the tab, then its child tabs (the close cascades to them). */
export function tabsClosedWith(tabs: Record<string, WorkspaceTab>, id: string): string[] {
  return [
    id,
    ...Object.values(tabs)
      .filter((t) => t.parentTabId === id)
      .map((t) => t.id),
  ]
}

/**
 * Portal key for a chat-linked child pane (terminal/document). Terminal is one
 * per chat; documents are keyed additionally by the open document's row id so a
 * chat can portal several document panes (one per open document) at once.
 */
export function portalKey(kind: 'terminal' | 'document', chatId: string, docId?: string): string {
  return docId ? `${kind}:${chatId}:${docId}` : `${kind}:${chatId}`
}
