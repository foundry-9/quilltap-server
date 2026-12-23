import { Directive, ElementRef, effect, inject, input } from '@angular/core';

/**
 * A number box that is never rewritten under the person typing. A half-typed
 * number (`-`, `1e`) reads as `''`, so a box redrawn from what the form then
 * stores would lose it; the box is written only when it says something other
 * than the value, as React's number inputs are.
 *
 * @example
 * <input #box type="number" aria-label="Max Tokens" [qtNumberText]="maxTokens()" (input)="set(box.value)" />
 */
@Directive({ selector: 'input[qtNumberText]' })
export class NumberText {
  readonly value = input.required<string | number | null | undefined>({ alias: 'qtNumberText' });

  constructor() {
    const box = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
    effect(() => {
      const value = this.value() ?? '';
      const same = typeof value === 'number' ? box.value !== '' && Number(box.value) === value : box.value === value;
      if (!same) box.value = String(value);
    });
  }
}
