/**
 * The one way a page moves the caret to a composer without being asked: when
 * a chat opens, when a turn ends, when words come back to be sent again.
 *
 * A person may be writing somewhere else by then, in a line being edited, a
 * dialog or another field, and the caret stays with them: taken away, the rest
 * of the sentence would land in the composer (#807). It moves only when
 * nobody has it (the focus is on the page itself, which is also where it goes
 * when the element that held it is removed, hidden or disabled), or when it is
 * in the composer already, on one of its buttons.
 *
 * @module lib/ui/composer-caret
 */

import { isEditableTarget } from '@/lib/keyboard/targets'

const LAYERS = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]'

/** Whether the caret may move to `editable`. `composer` is the element around it and its own buttons. */
export function mayTakeCaret(editable: HTMLElement, composer: Element): boolean {
  const page = editable.ownerDocument
  const held = page.activeElement
  if (!held || held === page.body || held === page.documentElement || !held.isConnected) return true
  if (editable.contains(held)) return true
  if (!composer.contains(held) || isEditableTarget(held)) return false
  // A picker or menu opened from the composer keeps its keys. The dialog the composer itself stands in does not count.
  const layer = held.closest(LAYERS)
  return !layer || layer.contains(editable)
}

/** Move the caret to `editable`, unless it is in use elsewhere. Says whether it moved. */
export function offerCaret(editable: HTMLElement | null | undefined, composerSelector: string, options?: FocusOptions): boolean {
  if (!editable || !mayTakeCaret(editable, editable.closest(composerSelector) ?? editable)) return false
  editable.focus(options)
  return true
}
