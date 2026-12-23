import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { LiteralOperand } from '@/lib/pascal/tool-draft';
import { literalOfKind } from '@/lib/ui/custom-tools/conditions';

import { ShownValue } from '../../ui/shown-value';
import { takenChoice } from '../../ui/taken-choice';

const KINDS: ReadonlyArray<{ value: LiteralOperand['kind']; label: string }> = [
  { value: 'number', label: 'number' },
  { value: 'string', label: 'text' },
  { value: 'boolean', label: 'true/false' },
];

/**
 * The literal right-hand side of a condition chip, for the outcome table and
 * the gate: a number / text / true-false picker where only the author can say
 * which is meant, then the field that kind takes. With `stateOptions` it is a
 * select of those instead. The port of `LiteralOperandField`.
 */
@Component({
  selector: 'qt-literal-operand-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShownValue],
  host: { class: 'contents' },
  template: `
    @if (stateOptions(); as states) {
      <select
        #state
        class="qt-select qt-select-sm w-28"
        aria-label="Inventory state"
        (change)="changed.emit({ kind: 'string', text: takenChoice(state, known() ? text() : '') })"
      >
        @if (!known()) {
          <option value="" selected>—</option>
        }
        @for (one of states; track one) {
          <option [value]="one" [selected]="one === text()">{{ one }}</option>
        }
      </select>
    } @else {
      @if (showTypePicker()) {
        <select #kind class="qt-select qt-select-sm" [class]="pickerClass()" aria-label="Literal type" (change)="changeKind(kind)">
          @for (one of kinds; track one.value) {
            <option [value]="one.value" [selected]="one.value === operand().kind">{{ one.label }}</option>
          }
        </select>
      }
      @switch (operand().kind) {
        @case ('boolean') {
          <select
            #answer
            class="qt-select qt-select-sm w-20"
            aria-label="Operand value"
            (change)="changed.emit({ kind: 'boolean', value: takenChoice(answer, truth()) === 'true' })"
          >
            <option value="true" [selected]="truth() === 'true'">true</option>
            <option value="false" [selected]="truth() === 'false'">false</option>
          </select>
        }
        @case ('string') {
          <input
            #words
            type="text"
            class="qt-input text-sm"
            [class]="textClass()"
            [value]="text()"
            aria-label="Operand text"
            (input)="changed.emit({ kind: 'string', text: words.value })"
          />
        }
        @default {
          <input
            #figure
            type="number"
            step="any"
            class="qt-input w-24 text-sm"
            [qtShownValue]="text()"
            aria-label="Operand number"
            (input)="changed.emit({ kind: 'number', text: figure.value })"
          />
        }
      }
    }
  `,
})
export class LiteralOperandField {
  readonly operand = input.required<LiteralOperand>();
  readonly showTypePicker = input(false);
  readonly pickerClass = input('');
  readonly textClass = input('w-28');
  /** A closed vocabulary for a text operand (the Inventory states). */
  readonly stateOptions = input<readonly string[] | null>(null);
  readonly changed = output<LiteralOperand>();

  protected readonly takenChoice = takenChoice;
  protected readonly kinds = KINDS;
  protected readonly text = computed(() => {
    const operand = this.operand();
    return operand.kind === 'boolean' ? '' : operand.text;
  });
  protected readonly known = computed(() => this.operand().kind === 'string' && !!this.stateOptions()?.includes(this.text()));
  protected readonly truth = computed(() => {
    const operand = this.operand();
    return operand.kind === 'boolean' && operand.value ? 'true' : 'false';
  });

  protected changeKind(select: HTMLSelectElement): void {
    const kind = takenChoice(select, this.operand().kind) as LiteralOperand['kind'];
    this.changed.emit(literalOfKind(kind, this.operand()));
  }
}
