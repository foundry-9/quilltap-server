import { Directive, ElementRef, afterNextRender, inject } from '@angular/core';

import { focusFirstField } from '@/lib/ui/first-field';

/**
 * Marks the field a dialog starts on, which may be drawn only once something
 * has been read. There as the dialog opens, it is found by its
 * `data-autofocus` (`DialogFocus`); drawn later, it takes the focus as it is
 * drawn, once, and only while nobody has put it anywhere else.
 */
@Directive({ selector: '[qtFirstField]', host: { 'data-autofocus': '' } })
export class FirstField {
  constructor() {
    const field = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender({ write: () => focusFirstField(field) });
  }
}
