/**
 * The field a dialog starts on, when it may be drawn only once something has
 * been read. It carries `data-autofocus`, so the dialog's own focus code finds
 * it when it is there as the dialog opens; drawn later, it is given the focus
 * by this, once, as it is drawn.
 *
 * Never on a timer: a person may be typing in another field by then, and the
 * rest of the sentence would land in this one.
 *
 * @module lib/ui/first-field
 */

/** Focus `field` while nobody has put the focus anywhere: it is on the dialog itself, or on the page. */
export function focusFirstField(field: HTMLElement | null | undefined): void {
  if (!field) return
  const held = field.ownerDocument.activeElement
  if (!held || held.contains(field)) field.focus()
}
