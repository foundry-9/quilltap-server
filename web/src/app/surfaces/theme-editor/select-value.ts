import { Directive, ElementRef, inject, input, type AfterContentChecked } from '@angular/core';

/**
 * The value a `<select>` shows, held the way React holds a controlled one:
 * after its options are drawn, and again after a choice the caller did not
 * take (a menu that goes back to its prompt, a choice that changes nothing).
 * A value no option has shows the first option that can be chosen.
 *
 * @example
 * <select [qtSelectValue]="unit()" (change)="unit.set(valueOf($event))">…</select>
 */
@Directive({
  selector: 'select[qtSelectValue]',
  // A listener of its own, so the view is checked after every choice.
  host: { '(change)': 'settled()' },
})
export class SelectValue implements AfterContentChecked {
  readonly qtSelectValue = input.required<string>();

  private readonly select = inject<ElementRef<HTMLSelectElement>>(ElementRef).nativeElement;

  ngAfterContentChecked(): void {
    const value = this.qtSelectValue();
    const options = [...this.select.options];
    const wanted = options.find((option) => option.value === value) ?? options.find((option) => !option.disabled);
    if (wanted && !wanted.selected) wanted.selected = true;
  }

  protected settled(): void {
    // Nothing to do here: `ngAfterContentChecked` runs once the handlers have.
  }
}
