/**
 * The Library's saved views, as data. Every screen that browses stored files
 * is one `LibraryBrowser` (`components/library/`) handed one of these: which
 * files it shows (`source`), how it lays them out at first (`layout`, with the
 * user's toggle remembered under `layoutKey`) and which of the browser's
 * actions it offers (`actions`, an allow-list the store's capabilities narrow
 * further, never widen).
 *
 * The views here are the store views (refactor 4.17 spec 7, §5.10): Files
 * (Quilltap Uploads), a project's own store, and any one store by id (the
 * Scriptorium's store page and the pickers). The picture views (My Photos, a
 * character's album, Avatar Rolls) are added to these unions as views, not as
 * new browsers.
 *
 * Client-safe: pure.
 *
 * @module lib/library/views
 */

import type { BrowserAction } from '@/lib/folder-browser/document-actions'

/** Which store a store view shows: one by id, Quilltap Uploads, or a project's own store. */
export type StoreRef = { id: string } | { uploads: true } | { projectId: string }

/** Where a view's files come from. */
export type LibrarySource = { kind: 'store'; store: StoreRef }

/** A layout a browser can draw: rows, or tiles ("Pictures"). */
export type LibraryLayout = 'list' | 'grid'

/** What a view may offer: every row action, plus uploading into the folder being browsed. */
export type LibraryActionId = BrowserAction | 'upload'

export type LibraryViewId = 'files' | 'project-files' | 'store'

export interface LibraryView {
  id: LibraryViewId
  source: LibrarySource
  /** The layout before the user has chosen one. */
  layout: LibraryLayout
  /**
   * The `localStorage` key the user's layout choice is kept under. Views that
   * share a key follow each other: a change in one browser reaches every open
   * browser on that key.
   */
  layoutKey: string
  /** The actions this view offers, where the store's capabilities allow them. */
  actions: readonly LibraryActionId[]
}

/**
 * The layout key every store view shares: the Scriptorium's browser has
 * always kept one choice for every store, and Files and a project's store
 * browse the same way.
 */
export const STORE_LAYOUT_KEY = 'quilltap.documentBrowser.layout'

/** Everything a store browser can do, in the order the ⋮ menu lists it. */
export const STORE_ACTIONS: readonly LibraryActionId[] = Object.freeze([
  'open',
  'rename',
  'move',
  'copy',
  'link',
  'show-links',
  'unlink',
  'describe',
  'workbench',
  'download',
  'share',
  'delete',
  'upload',
])

function storeViewOf(id: LibraryViewId, store: StoreRef): LibraryView {
  return {
    id,
    source: { kind: 'store', store },
    layout: 'list',
    layoutKey: STORE_LAYOUT_KEY,
    actions: STORE_ACTIONS,
  }
}

/** Files: Quilltap Uploads, the files that belong to no project. */
export function filesView(): LibraryView {
  return storeViewOf('files', { uploads: true })
}

/** A project's own store (its `officialMountPointId`, or the one the start-up heal would pick). */
export function projectFilesView(projectId: string): LibraryView {
  return storeViewOf('project-files', { projectId })
}

/** One store by id: the Scriptorium's store page, Document Mode's picker, the attachment picker. */
export function storeView(storeId: string): LibraryView {
  return storeViewOf('store', { id: storeId })
}

/** Whether a view offers an action (the store's capabilities are asked separately). */
export function viewAllows(view: LibraryView, action: LibraryActionId): boolean {
  return view.actions.includes(action)
}

/** A store ref's kind, for the code that resolves it. */
export function storeRefKind(ref: StoreRef): 'id' | 'uploads' | 'project' {
  if ('id' in ref) return 'id'
  if ('uploads' in ref) return 'uploads'
  return 'project'
}
