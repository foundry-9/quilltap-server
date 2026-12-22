import { Directive } from '@angular/core';

import { activateOnKey, type ActivationKeyEvent } from '@/lib/ui/activate-on-key';

/**
 * Keyboard activation for an element given `role="button"` (WCAG 2.1.1): the
 * Angular form of React's `onKeyDown={activateOnKey}`
 * (`components/ui/activate-on-key.ts`). The function itself lives in
 * `lib/ui/activate-on-key.ts`, one copy for both UIs.
 *
 * Enter or Space on the element dispatches a real click on it, so it reaches
 * the same `(click)` a pointer does: its own, or a card's or row's further
 * up. A key pressed inside the element (on a real button within a clickable
 * card, say) is left alone. Used where a native `<button>` won't do: inside a
 * `<tr>`, or around text that themes would restyle as a command.
 *
 * The directive answers the keys and nothing else; the element still names
 * its own `role="button"` and `tabindex="0"`, as React's callers do.
 *
 * @example
 * <span role="button" tabindex="0" qtActivateOnKey (click)="open()">{{ name }}</span>
 */
@Directive({
  selector: '[qtActivateOnKey]',
  host: { '(keydown)': 'onKeydown($event)' },
})
export class ActivateOnKey {
  protected onKeydown(event: ActivationKeyEvent): void {
    activateOnKey(event);
  }
}
