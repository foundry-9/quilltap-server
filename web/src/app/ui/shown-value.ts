import { Directive, ElementRef, effect, inject, input } from '@angular/core';

/**
 * A field that shows a value worked out from what is typed in it (rounded,
 * coerced, answered by the server): `<input [qtShownValue]="figure()">` in
 * place of `[value]`. While a person is in the field their own text stands;
 * once they leave it, it shows the value. Without this, "1." comes back as
 * "1", and the 5 that follows makes it 15.
 */
@Directive({ selector: 'input[qtShownValue], textarea[qtShownValue]', host: { '(blur)': 'show(true)' } })
export class ShownValue {
  readonly value = input.required<string>({ alias: 'qtShownValue' });
  private readonly field = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement>>(ElementRef).nativeElement;

  constructor() {
    effect(() => {
      this.value();
      this.show(false);
    });
  }

  protected show(left: boolean): void {
    if (!left && document.activeElement === this.field) return;
    if (this.field.value !== this.value()) this.field.value = this.value();
  }
}
