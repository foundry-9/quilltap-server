/**
 * Where a key event came from: the two questions a shortcut asks before it acts.
 *
 * @module lib/keyboard/targets
 */

/** True when the event's target takes typing: an input, a text area, a select or editable text. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).tagName !== 'string') return false
  const el = target as HTMLElement
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable === true) return true
  // The attribute as well as the property: some DOMs (jsdom among them) do
  // not compute `isContentEditable`.
  return typeof el.closest === 'function' && el.closest(EDITABLE_HOST) !== null
}

const EDITABLE_HOST = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'

/**
 * True when the key event came from inside an open dialog. A dialog owns its
 * keys: `BaseModal` closes on a bubbling `document` Escape too, so a shortcut
 * answering the same Escape would act behind it (#304).
 */
export function isFromDialog(event: Pick<Event, 'target'>): boolean {
  const target = event.target
  if (!target || typeof (target as Element).closest !== 'function') return false
  return (target as Element).closest('[role="dialog"],[role="alertdialog"]') !== null
}
