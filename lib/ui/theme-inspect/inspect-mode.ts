/**
 * Calliope's inspector — what inspect mode is made of, apart from the
 * framework that draws it: the bridges the editor and the gallery register,
 * where an element's outline goes, what the inspector leaves alone, and the
 * events it keeps from the app. Shared by the React and the Angular app.
 *
 * @module lib/ui/theme-inspect/inspect-mode
 */

import type { ResolvedTheme } from '@/lib/themes/engine/client'
import { isInspectIgnored } from './dom'
import { hookByClass } from './model'

/** What an open theme editor offers the inspector. */
export interface EditorBridge {
  draftName: string
  /** The draft as resolved now. */
  resolved: ResolvedTheme
  goToToken: (name: string) => boolean
  hasStylesheet: boolean
  /** Open the Custom CSS section and insert an empty rule for `selector` at the cursor. */
  writeCss: (selector: string) => void
  /** Begin a stylesheet (the draft has none); resolves whether it was begun. */
  beginStylesheet: () => Promise<boolean>
  /** Open the specimen gallery tab beside the editor. */
  openGallery: () => void
  /** Open Calliope's panel with `text` begun in her composer (Spec J Stage 3). */
  askCalliope: (text: string) => void
}

/** What an open specimen gallery offers the inspector. */
export interface GalleryBridge {
  /** Scroll to and focus the specimen of `className`. */
  reveal: (className: string) => void
}

/** Where an element is on the window. */
export interface Box {
  top: number
  left: number
  width: number
  height: number
}

export const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return { top: r.top, left: r.left, width: r.width, height: r.height }
}

export const isHookClass = (c: string) => hookByClass(c) !== undefined

/** An element of the app proper: not the inspector, not the Atelier's panel, not a gallery stage. */
export const outsideInspector = (el: Element) => !isInspectIgnored(el) && !el.closest('[data-specimen-stage]')

/** The events a click is made of; while inspecting, none reaches the app outside the inspector. */
export const SWALLOWED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick'] as const
