/**
 * Keyboard activation for an element given `role="button"` (WCAG 2.1.1).
 *
 * Enter or Space dispatches a real click on the element, so it reaches the
 * same click handler a pointer does: its own, or a card's or row's further
 * up. Used where a native `<button>` won't do: inside a `<tr>`, or around text
 * that themes would restyle as a command (two bundled themes set every
 * `button` in tracked capitals).
 *
 * Takes any event with the few fields below.
 *
 * @module lib/ui/activate-on-key
 */

/** The part of a keyboard event this needs. */
export interface ActivationKeyEvent {
  key: string
  target: EventTarget | null
  currentTarget: EventTarget | null
  preventDefault(): void
}

export function activateOnKey(e: ActivationKeyEvent): void {
  if (e.key !== 'Enter' && e.key !== ' ') return
  if (e.target !== e.currentTarget) return
  e.preventDefault()
  ;(e.currentTarget as HTMLElement | null)?.click()
}
