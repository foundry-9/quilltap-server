/**
 * The stack of open modals, read from the DOM. Every modal paints at one
 * z-index, so the one later in the document is the one on top; each workspace
 * pane has its own stack, under the window's (#645). The React shell
 * (`components/ui/BaseModal.tsx`) and the Angular one
 * (`web/src/app/ui/modal.ts`, 5.0 port, phase A4) both ask these functions:
 * one copy of the rules.
 *
 * @module lib/ui/dialog-stack
 */

import { dialogOf, sharesDialogLayer } from '@/lib/ui/dialog-routing'

/** Marks an open BaseModal's dialog element, so the stack can be read from the DOM. */
export const MODAL_ATTR = 'data-qt-modal'

/**
 * A BaseModal's place in the tree of open modals: its overlay and the open
 * modals rendered inside its children. The stack is the DOM order of the
 * overlays in their container (a pane's dialog host, or the body), and React
 * appends portals in commit order — child first — so a parent and a nested
 * child mounting in one commit (a workspace tab shown again, or both opened at
 * once) land child-under-parent (#351). After the commit each modal moves any
 * nested child that landed before it, with that child's own nested modals, to
 * the top.
 */
export interface ModalNestNode {
  overlay: { current: HTMLElement | null }
  children: Set<ModalNestNode>
}

/** Append a modal's overlay to the end of its container, then its nested modals' in turn. */
export function moveToTop(node: ModalNestNode): void {
  const overlay = node.overlay.current
  const container = overlay?.parentNode
  if (!overlay || !container) return
  container.appendChild(overlay)
  for (const child of node.children) moveToTop(child)
}

/**
 * Whether another BaseModal was opened over `modal`. Every modal paints at the
 * same z-index, so the one later in the document is the one on top — the stack
 * is the DOM order of the open modals, and nothing else needs to keep it. Each
 * workspace pane has its own stack, under the window's (#645): a modal in the
 * other pane is not above this one; a modal on the window is.
 */
export function aModalIsAbove(modal: HTMLElement | null): boolean {
  if (!modal || typeof document === 'undefined') return false
  const open = [...document.querySelectorAll(`[${MODAL_ATTR}]`)].filter((other) => sharesDialogLayer(modal, other))
  const last = open[open.length - 1]
  return last !== undefined && last !== modal && !modal.contains(last)
}

/**
 * Whether an event belongs to another dialog layered over `modal`: a BaseModal
 * opened above it; or its target is inside another dialog, or focus is (a
 * topmost dialog holds focus, so this also covers a click on that dialog's own
 * backdrop); or a confirmation (`alertdialog`, always on top) is open, whether
 * or not it took focus. Only dialogs in `modal`'s own stack count — its pane,
 * or the window above it.
 */
export function anotherDialogOwns(modal: HTMLElement | null, target: EventTarget | null): boolean {
  if (typeof document === 'undefined') return false
  if (aModalIsAbove(modal)) return true
  // Another BaseModal is in the stack, and none is above this one, so it is
  // beneath: focus or a click still sitting in it (the opener of a child that
  // has not yet taken focus) does not make it the owner.
  const others = [dialogOf(target), dialogOf(document.activeElement), ...document.querySelectorAll('[role="alertdialog"]')]
  return others.some(
    (dialog) =>
      dialog !== null &&
      dialog !== modal &&
      !modal?.contains(dialog) &&
      !dialog.hasAttribute(MODAL_ATTR) &&
      sharesDialogLayer(modal, dialog),
  )
}
