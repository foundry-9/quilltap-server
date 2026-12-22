/**
 * Dialog routing, read from the DOM (#645).
 *
 * Inside the workspace a dialog covers the pane it was opened from: it is
 * portalled into that pane's dialog host (`PaneDialogHost`, one per pane, see
 * `components/workspace/pane-dialog-layer.tsx`), not into `document.body`.
 * Several dialogs can then be open at once, one stack per pane, plus the
 * window-wide surfaces (the image viewers, a dialog opened over one) on the
 * body above them all. These helpers answer, from the DOM alone, the questions
 * the shells (`BaseModal`, `SlideOverPanel`) and the imperative helpers
 * (`lib/alert.tsx`, and the Angular dialog service) ask:
 *
 * - which pane an element is in (`paneOfElement`), read from the
 *   `data-qt-workspace-pane` the workspace writes on each pane's content,
 *   chrome and dialog host;
 * - whether a dialog's stack is the same as another's (`sharesDialogLayer`):
 *   the same pane, or the window, which is above every pane;
 * - whether an Escape or a press belongs to a dialog's pane at all
 *   (`eventReachesDialog`): Escape reaches a pane's dialog only while focus is
 *   inside that pane, and only a press inside a dialog's own host is
 *   "outside" the dialog — a press in the other pane, a tab strip or the rail
 *   is not;
 * - where a dialog summoned without a React parent opens
 *   (`imperativeDialogContainer`).
 *
 * Outside the workspace there are no hosts, every answer is "the window", and
 * dialogs behave as they always have.
 *
 * @module lib/ui/dialog-routing
 */

import type { PaneId } from '@/lib/workspace/types'

/** Marks a pane's dialog host. */
export const DIALOG_HOST_ATTR = 'data-qt-dialog-host'

/** Names the workspace pane an element belongs to (`left` / `right`). */
export const WORKSPACE_PANE_ATTR = 'data-qt-workspace-pane'

/** Set on the host of the focused pane. */
export const FOCUSED_HOST_ATTR = 'data-focused'

/**
 * Marks a window-wide modal surface: an image viewer, or a dialog on the body.
 * While one is open, a new dialog opens window-wide too, so it paints above it.
 */
export const WINDOW_LAYER_ATTR = 'data-qt-window-layer'

/** Spread onto a window-wide modal surface's root: `<div {...windowLayerProps}>`. */
export const windowLayerProps = { [WINDOW_LAYER_ATTR]: '' } as const

function asElement(node: EventTarget | Node | null | undefined): Element | null {
  return typeof Element !== 'undefined' && node instanceof Element ? node : null
}

/** The pane an element is drawn in, or null for the window (the body, the rail, the page toolbar). */
export function paneOfElement(node: EventTarget | Node | null | undefined): PaneId | null {
  const el = asElement(node)
  const value = el?.closest(`[${WORKSPACE_PANE_ATTR}]`)?.getAttribute(WORKSPACE_PANE_ATTR)
  return value === 'left' || value === 'right' ? value : null
}

/** The pane dialog host an element sits in, or null when it is on the window. */
export function dialogHostOf(node: EventTarget | Node | null | undefined): HTMLElement | null {
  const el = asElement(node)
  return (el?.closest(`[${DIALOG_HOST_ATTR}]`) as HTMLElement | null) ?? null
}

/** The dialog (or alert) an element belongs to, if any. */
export function dialogOf(node: EventTarget | Node | null | undefined): Element | null {
  return asElement(node)?.closest('[role="dialog"],[role="alertdialog"]') ?? null
}

/**
 * Whether `other` is in `dialog`'s stack: on the window (above every pane, so
 * it always counts), or in the same pane. A dialog on the window does not
 * count what sits in the panes beneath it.
 */
export function sharesDialogLayer(dialog: Element | null, other: Element | null): boolean {
  const otherPane = paneOfElement(other)
  return otherPane === null || otherPane === paneOfElement(dialog)
}

function hostForPane(pane: PaneId): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${DIALOG_HOST_ATTR}][${WORKSPACE_PANE_ATTR}="${pane}"]`)
}

function hostIsDrawn(host: HTMLElement): boolean {
  return host.style.display !== 'none'
}

/**
 * Whether an Escape or a press belongs to the pane `dialog` is in. A dialog
 * on the window answers as before (true). In a pane:
 * - a press counts only inside the dialog's own host — its backdrop; a press
 *   in the other pane, a tab strip, the rail or the page toolbar leaves it be;
 * - Escape counts only while focus is inside the dialog's pane (its dialogs,
 *   its view, its tab strip). Escape pressed in the rail, the page toolbar or
 *   with focus nowhere leaves every pane's dialog open.
 */
export function eventReachesDialog(dialog: Element | null, event: Event): boolean {
  const host = dialogHostOf(dialog)
  if (!host) return true
  if (event.type === 'keydown') {
    const active = typeof document !== 'undefined' ? document.activeElement : null
    return paneOfElement(active) === paneOfElement(host)
  }
  return host.contains(event.target as Node | null)
}

/** Whether a window-wide modal surface (an image viewer, a dialog on the body) is open. */
export function windowLayerOpen(): boolean {
  return typeof document !== 'undefined' && document.querySelector(`[${WINDOW_LAYER_ATTR}]`) !== null
}

/** Where a dialog was asked for: a tab, a pane, or neither (read the focused pane). */
export interface DialogOrigin {
  tabId: string | null
  pane: PaneId | null
}

/** The pane of the element holding focus, when it is in the workspace. */
export function paneOfFocus(): PaneId | null {
  if (typeof document === 'undefined') return null
  return paneOfElement(document.activeElement)
}

/**
 * The container a dialog summoned without a React parent (`showConfirmation`,
 * `showAlert`, `showPrompt`) portals into: the dialog host of the pane that
 * asked — `origin`'s, else the focused element's — else the focused pane's;
 * null for the window (`document.body`). It opens on the window when there is
 * no workspace, when a window-wide surface is open (a confirm asked from an
 * image viewer paints above it), and when it was asked from a dialog on the
 * window (the Console).
 */
export function imperativeDialogContainer(origin?: Element | null): HTMLElement | null {
  if (typeof document === 'undefined') return null
  if (!document.querySelector(`[${DIALOG_HOST_ATTR}]`)) return null
  if (windowLayerOpen()) return null
  const asker = origin ?? document.activeElement
  const pane = paneOfElement(asker)
  if (pane) {
    const host = hostForPane(pane)
    if (host && hostIsDrawn(host)) return host
  } else if (dialogOf(asker)) {
    return null
  }
  return document.querySelector<HTMLElement>(`[${DIALOG_HOST_ATTR}][${FOCUSED_HOST_ATTR}]`)
}
