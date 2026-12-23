import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { NumberOrParamValue } from '@/lib/pascal/tool-draft';

import { Icon } from '../../ui/icon';
import { ShownValue } from '../../ui/shown-value';
import { ParamRefSelect, RawRefBadge } from './chip-parts';

/**
 * A number that may instead be drawn from a parameter: a field with a button
 * that turns it into a list of the parameters that will do. The port of
 * `NumberOrParamField`.
 */
@Component({
  selector: 'qt-number-or-param-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ParamRefSelect, RawRefBadge, ShownValue],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-1">
      @if (value(); as held) {
        @if (held.kind === 'literal') {
          <input
            #figure
            type="number"
            step="any"
            class="qt-input w-24"
            [class.qt-input-error]="hasError()"
            [qtShownValue]="held.text"
            [placeholder]="placeholder()"
            [attr.aria-label]="label()"
            (input)="changed.emit({ kind: 'literal', text: figure.value })"
          />
        } @else if (held.kind === 'state') {
          <qt-raw-ref-badge
            [hasError]="hasError()"
            hint="This field draws from persistent state. Edit $state references in the raw JSON, or swap to a literal."
          >$state: {{ held.path }} → {{ held.fallback }}</qt-raw-ref-badge>
        } @else if (held.kind === 'inventory') {
          <qt-raw-ref-badge
            [hasError]="hasError()"
            hint="This field draws from an object the rolling character carries. Edit $inventory references in the raw JSON, or swap to a literal."
          >$inventory: {{ held.path }} → {{ held.fallback }}</qt-raw-ref-badge>
        } @else {
          <qt-param-ref-select
            [value]="held.name"
            [names]="paramNames()"
            [label]="label() + ' parameter'"
            [hasError]="hasError()"
            (changed)="changed.emit({ kind: 'param', name: $event })"
          />
        }
      }
      <button
        type="button"
        class="qt-button qt-button-ghost qt-button-sm"
        [disabled]="value().kind === 'literal' && paramNames().length === 0"
        [attr.title]="swapTitle()"
        [attr.aria-label]="'Toggle ' + label() + ' between a literal and a parameter reference'"
        (click)="swap()"
      >
        <qt-icon name="swap" class="w-3.5 h-3.5" />
      </button>
    </div>
  `,
})
export class NumberOrParamField {
  readonly value = input.required<NumberOrParamValue>();
  /** The parameters that may be named: numeric ones. */
  readonly paramNames = input.required<readonly string[]>();
  /** Shown while a literal is blank: the field's default. */
  readonly placeholder = input('');
  readonly hasError = input(false);
  readonly label = input.required<string>();
  readonly changed = output<NumberOrParamValue>();

  protected readonly swapTitle = computed(() => {
    const { kind } = this.value();
    if (kind === 'literal') {
      return this.paramNames().length === 0 ? 'Declare a numeric parameter first' : 'Use a parameter instead of a number';
    }
    return kind === 'param' ? 'Use a literal number instead' : `Replace this $${kind} reference with a literal number`;
  });

  protected swap(): void {
    this.changed.emit(
      this.value().kind === 'literal' ? { kind: 'param', name: this.paramNames()[0] ?? '' } : { kind: 'literal', text: '' },
    );
  }
}
