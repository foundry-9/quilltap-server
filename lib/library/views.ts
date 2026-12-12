/**
 * The Library's saved views, as data. Every screen that browses stored files
 * is one `LibraryBrowser` (`components/library/`) handed one of these: which
 * files it shows (`source`), how it lays them out at first (`layout`, with the
 * user's toggle remembered under `layoutKey`), whether it shows pictures only
 * (`imagesOnly`) and which of the browser's actions it offers (`actions`, an
 * allow-list each file's store capabilities narrow further, never widen).
 *
 * The views (refactor 4.17 spec 7, §5.10): Files (Quilltap Uploads), a
 * project's own store, any one store by id (the Scriptorium's store page and
 * the pickers), My Photos (the roll-up of every album, or one album), a
 * character's Photo Album (its vault rooted at `photos/`) and its Avatar
 * Rolls. A new screen over stored files is a new view here, not a new browser.
 *
 * Client-safe: pure.
 *
 * @module lib/library/views
 */

import type { BrowserAction } from '@/lib/folder-browser/document-actions'

/**
 * Which store a store view shows: one by id, Quilltap Uploads, a project's
 * own store, or a character's vault (by the character's id).
 */
export type StoreRef = { id: string } | { uploads: true } | { projectId: string } | { characterVault: string }

/** Where a view's files come from. */
export type LibrarySource =
  /** One store, optionally rooted at a folder (the view cannot go above it). */
  | { kind: 'store'; store: StoreRef; folder?: string }
  /**
   * My Photos: with no album, the roll-up of every album outside the
   * character vaults (`GET /api/v1/photos`); with one, that store rooted at
   * its `photos/` folder.
   */
  | { kind: 'photo-albums'; album?: string | null }
  /** A character's Avatar Rolls (`GET /api/v1/characters/[id]/avatar-rolls`). */
  | { kind: 'avatar-rolls'; characterId: string }

/** A layout a browser can draw: rows, or tiles ("Pictures"). */
export type LibraryLayout = 'list' | 'grid'

/**
 * What a file's ⋮ menu can offer: every store action, plus two the picture
 * views add — make the picture the character's avatar, and keep an avatar
 * roll in the character's album.
 */
export type LibraryItemAction = BrowserAction | 'set-avatar' | 'keep-in-album'

/** What a view may offer: every item action, plus uploading into the folder being browsed. */
export type LibraryActionId = LibraryItemAction | 'upload'

export type LibraryViewId = 'files' | 'photos' | 'character-album' | 'avatar-rolls' | 'project-files' | 'store'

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
  /** Show only pictures (an avatar picker). */
  imagesOnly?: boolean
  /** The actions this view offers, where the store's capabilities allow them. */
  actions: readonly LibraryActionId[]
}

/**
 * The layout key every store view shares: the Scriptorium's browser has
 * always kept one choice for every store, and Files and a project's store
 * browse the same way.
 */
export const STORE_LAYOUT_KEY = 'quilltap.documentBrowser.layout'

/** The layout key the picture views share (My Photos, a character's album, Avatar Rolls). */
export const PICTURE_LAYOUT_KEY = 'quilltap.library.pictures.layout'

/** The folder a character's album, and one album in My Photos, is rooted at. */
export const PHOTOS_FOLDER = 'photos'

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

/** A character's album: the store's menu, plus making a picture the avatar. */
const ALBUM_ACTIONS: readonly LibraryActionId[] = Object.freeze(['set-avatar', ...STORE_ACTIONS])

/** Avatar Rolls: the album's menu and keeping a roll in the album; nothing is uploaded into the rolls. */
const ROLL_ACTIONS: readonly LibraryActionId[] = Object.freeze([
  'set-avatar',
  'keep-in-album',
  ...STORE_ACTIONS.filter((action) => action !== 'upload'),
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

/**
 * My Photos: every album outside the character vaults, listed once each
 * (`album` absent or null), or one store's album rooted at its `photos/`
 * folder. Pictures first: tiles by default.
 */
export function photosView(album?: string | null): LibraryView {
  return {
    id: 'photos',
    source: { kind: 'photo-albums', album: album ?? null },
    layout: 'grid',
    layoutKey: PICTURE_LAYOUT_KEY,
    actions: album ? STORE_ACTIONS : STORE_ACTIONS.filter((action) => action !== 'upload'),
  }
}

/** A character's Photo Album: its vault, rooted at `photos/`. */
export function characterAlbumView(characterId: string): LibraryView {
  return {
    id: 'character-album',
    source: { kind: 'store', store: { characterVault: characterId }, folder: PHOTOS_FOLDER },
    layout: 'grid',
    layoutKey: PICTURE_LAYOUT_KEY,
    actions: ALBUM_ACTIONS,
  }
}

/** A character's Avatar Rolls: the pictures the avatar cache developed for it. */
export function avatarRollsView(characterId: string): LibraryView {
  return {
    id: 'avatar-rolls',
    source: { kind: 'avatar-rolls', characterId },
    layout: 'grid',
    layoutKey: PICTURE_LAYOUT_KEY,
    actions: ROLL_ACTIONS,
  }
}

/** A view narrowed for an avatar picker: pictures only. */
export function pickerView(view: LibraryView): LibraryView {
  return { ...view, imagesOnly: true }
}

/** Whether a view offers an action (the store's capabilities are asked separately). */
export function viewAllows(view: LibraryView, action: LibraryActionId): boolean {
  return view.actions.includes(action)
}

/** Whether a view shows pictures first: its image files open in the picture viewer. */
export function isPictureView(view: LibraryView): boolean {
  return view.id === 'photos' || view.id === 'character-album' || view.id === 'avatar-rolls'
}

/** The character a view's avatar actions act for, if it has one. */
export function viewCharacterId(view: LibraryView): string | null {
  if (view.source.kind === 'avatar-rolls') return view.source.characterId
  if (view.source.kind === 'store' && 'characterVault' in view.source.store) return view.source.store.characterVault
  return null
}

/** A store ref's kind, for the code that resolves it. */
export function storeRefKind(ref: StoreRef): 'id' | 'uploads' | 'project' | 'character' {
  if ('id' in ref) return 'id'
  if ('uploads' in ref) return 'uploads'
  if ('projectId' in ref) return 'project'
  return 'character'
}
