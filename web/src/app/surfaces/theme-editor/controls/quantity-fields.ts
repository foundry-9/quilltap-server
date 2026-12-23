import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { Quantity } from '@/lib/themes/engine/client';

import { NumberField } from './number-field';
import { WordSelect } from './word-select';

/** A number and its unit. The port of `QuantityFields` (`components/theme-editor/controls.tsx`). */
@Component({
  selector: 'qt-quantity-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NumberField, WordSelect],
  host: { class: 'inline-flex items-center gap-1' },
  template: `
    <qt-number-field [value]="quantity().number" [label]="label() + ', amount'" [min]="0" (changed)="amount($event)" />
    <qt-word-select [value]="quantity().unit" [label]="label() + ', unit'" [words]="units()" (changed)="unit($event)" />
  `,
})
export class QuantityFields {
  readonly quantity = input.required<Quantity>();
  readonly label = input.required<string>();
  readonly units = input.required<readonly string[]>();
  readonly changed = output<Quantity>();

  protected amount(number: number): void {
    this.changed.emit({ ...this.quantity(), number });
  }

  protected unit(unit: string): void {
    this.changed.emit({ ...this.quantity(), unit });
  }
}
