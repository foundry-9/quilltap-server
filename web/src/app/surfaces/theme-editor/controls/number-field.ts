import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, linkedSignal, output, viewChild } from '@angular/core';

import { formatNumber } from '@/lib/themes/engine/client';

import { valueOf } from '../dom';

/**
 * A number to type in. It commits each number it can read inside the bounds,
 * and keeps what is being typed ("1.") until the value it shows changes
 * elsewhere. The port of `NumberField` (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-number-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <input
      #field
      type="number"
      class="qt-input qt-text-xs w-24 flex-shrink-0"
      [attr.min]="min() ?? null"
      [attr.max]="max() ?? null"
      [attr.step]="step()"
      [attr.aria-label]="label()"
      [attr.aria-invalid]="read() === null ? 'true' : null"
      (input)="typed(valueOf($event))"
      (blur)="settle()"
    />
  `,
})
export class NumberField {
  readonly value = input.required<number>();
  readonly label = input.required<string>();
  readonly min = input<number>();
  readonly max = input<number>();
  readonly step = input<number | 'any'>('any');
  /** Whole numbers only. */
  readonly integer = input(false);

  readonly changed = output<number>();

  protected readonly valueOf = valueOf;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly text = linkedSignal<number, string>({
    source: this.value,
    computation: (value, previous) => (previous && Number(previous.value) === value ? previous.value : formatNumber(value)),
  });
  protected readonly read = computed(() => this.numberIn(this.text()));

  constructor() {
    // Written only when it differs: a number box half typed ("1.") reads as empty, and writing that back would clear it.
    effect(() => {
      const text = this.text();
      const field = this.field().nativeElement;
      if (field.value !== text) field.value = text;
    });
  }

  protected typed(text: string): void {
    this.text.set(text);
    const number = this.read();
    if (number !== null && number !== this.value()) this.changed.emit(number);
  }

  protected settle(): void {
    if (this.read() !== null) return;
    const text = formatNumber(this.value());
    this.text.set(text);
    this.field().nativeElement.value = text;
  }

  private numberIn(text: string): number | null {
    if (text.trim() === '') return null;
    const number = Number(text);
    if (!Number.isFinite(number) || (this.integer() && !Number.isInteger(number))) return null;
    const min = this.min();
    const max = this.max();
    return (min !== undefined && number < min) || (max !== undefined && number > max) ? null : number;
  }
}
