import { Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/**
 * Focuses a control when it is drawn: React's `autoFocus`. For a field a
 * person has just asked for (an in-place rename, a new folder's name), never
 * for one that is there when a page opens.
 *
 * @example
 * @if (renaming()) {
 *   <input qtAutofocus class="qt-input" aria-label="Rename" />
 * }
 */
@Directive({ selector: '[qtAutofocus]' })
export class Autofocus {
  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender({ write: () => element.focus() });
  }
}
