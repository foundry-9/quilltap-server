import { Directive, ElementRef, afterEveryRender, inject, input, output } from '@angular/core';

/**
 * Fields that show what is stored, not what was last pressed: React's
 * controlled inputs, for the settings cards.
 *
 * A setting is saved the moment its control changes, and a save the server
 * refuses is rolled back. The browser moves the control without Angular's
 * knowing, so a plain `[checked]="on()"` whose value ends where it began
 * leaves the box ticked over a setting that is off. These write the element
 * after every render instead, whenever it differs from the value given.
 */

/** A checkbox or a radio button: `<input type="checkbox" [qtChecked]="on()" (qtCheckedChange)="save($event)" />`. */
@Directive({
  selector: 'input[qtChecked]',
  host: { '(change)': 'qtCheckedChange.emit(element.checked)' },
})
export class CheckedInput {
  readonly qtChecked = input.required<boolean>();
  /** What the control was just set to. */
  readonly qtCheckedChange = output<boolean>();

  protected readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;

  constructor() {
    afterEveryRender({
      write: () => {
        if (this.element.checked !== this.qtChecked()) this.element.checked = this.qtChecked();
      },
    });
  }
}

/**
 * A text field, a number field, a textarea or a select:
 * `<input type="text" [qtValue]="draft()" (qtValueChange)="draft.set($event)" />`.
 * A select whose value is none of its options shows its first, as React's does.
 */
@Directive({
  selector: 'input[qtValue], textarea[qtValue], select[qtValue]',
  host: { '(input)': 'typed()', '(change)': 'chosen()' },
})
export class ValueInput {
  readonly qtValue = input.required<string | number>();
  /** What was just typed (each keystroke) or chosen. */
  readonly qtValueChange = output<string>();

  protected readonly element = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>>(ElementRef)
    .nativeElement;

  constructor() {
    afterEveryRender({ write: () => this.sync() });
  }

  protected typed(): void {
    if (!(this.element instanceof HTMLSelectElement)) this.qtValueChange.emit(this.element.value);
  }

  protected chosen(): void {
    if (this.element instanceof HTMLSelectElement) this.qtValueChange.emit(this.element.value);
  }

  private sync(): void {
    const element = this.element;
    const wanted = String(this.qtValue());
    if (element.value === wanted) return;
    if (!(element instanceof HTMLSelectElement)) {
      element.value = wanted;
      return;
    }
    const options = [...element.options];
    const index = options.findIndex((option) => option.value === wanted);
    element.selectedIndex = index >= 0 ? index : options.findIndex((option) => !option.disabled);
  }
}

/** Both, for a card's `imports`. */
export const CONTROLLED = [CheckedInput, ValueInput] as const;
