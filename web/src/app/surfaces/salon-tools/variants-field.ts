import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import type { SchemaProperty } from '@/lib/ui/salon/run-tool-schema';

import { ShownValue } from '../../ui/shown-value';

function variantOf(variants: readonly SchemaProperty[], value: unknown): number {
  if (value === undefined) return 0;
  const at = variants.findIndex((variant) => {
    if (variant.enum) return variant.enum.some((option) => option === value);
    if (variant.type === 'integer' || variant.type === 'number') return typeof value === 'number';
    return variant.type === 'string' && typeof value === 'string';
  });
  return at >= 0 ? at : 0;
}

/** A field that takes one of several shapes (a number of sides, or a named kind of roll): the shape, then the value (`VariantsField` in React's `JsonSchemaForm`). */
@Component({
  selector: 'qt-variants-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShownValue],
  host: { class: 'contents' },
  template: `
    <div class="space-y-2">
      @if (variants().length > 1) {
        <div class="flex gap-3 flex-wrap" role="radiogroup" [attr.aria-label]="label() + ': kind of value'">
          @for (variant of variants(); track $index) {
            <label class="flex items-center gap-1.5 text-sm qt-text cursor-pointer">
              <input type="radio" class="qt-radio" [name]="fieldId() + '-variant'" [checked]="shape() === $index" (change)="reshape($index)" />
              {{ nameOf(variant, $index) }}
            </label>
          }
        </div>
      }
      @if (active()?.enum; as options) {
        <select #select [id]="fieldId()" [attr.aria-labelledby]="fieldId() + '-label'" class="qt-select w-full text-sm" (change)="pick(select.value)">
          <option value="" [selected]="held() === ''">Select...</option>
          @for (option of options; track option) {
            <option [value]="option" [selected]="held() === '' + option">{{ option }}</option>
          }
        </select>
      } @else if (numeric()) {
        <input
          #number
          type="number"
          [id]="fieldId()"
          [attr.aria-labelledby]="fieldId() + '-label'"
          class="qt-input w-full text-sm"
          [qtShownValue]="isNumber() ? held() : ''"
          [attr.min]="active()?.minimum"
          [attr.max]="active()?.maximum"
          [attr.step]="active()?.type === 'integer' ? 1 : 'any'"
          (input)="type(number.value)"
        />
      } @else {
        <input #text type="text" [id]="fieldId()" [attr.aria-labelledby]="fieldId() + '-label'" class="qt-input w-full text-sm" [value]="held()" (input)="changed.emit(text.value === '' ? undefined : text.value)" />
      }
    </div>
  `,
})
export class VariantsField {
  /** The control's id; its visible label's is this with `-label` after it. */
  readonly fieldId = input.required<string>();
  readonly label = input.required<string>();
  readonly variants = input.required<readonly SchemaProperty[]>();
  readonly value = input<unknown>();
  readonly changed = output<unknown>();

  /** The shape the value has when the field is first drawn; after that, the one chosen. */
  protected readonly shape = linkedSignal<readonly SchemaProperty[], number>({
    source: this.variants,
    computation: (variants, previous) => previous?.value ?? variantOf(variants, this.value()),
  });
  protected readonly active = computed(() => this.variants()[this.shape()] ?? this.variants()[0]);
  protected readonly numeric = computed(() => this.active()?.type === 'integer' || this.active()?.type === 'number');
  protected readonly isNumber = computed(() => typeof this.value() === 'number');
  protected readonly held = computed(() => String(this.value() ?? ''));

  protected nameOf(variant: SchemaProperty, index: number): string {
    if (variant.enum) return variant.enum.join(' / ');
    if (variant.type === 'integer' || variant.type === 'number') {
      return `Number${variant.minimum !== undefined ? ` (${variant.minimum}-${variant.maximum ?? '...'})` : ''}`;
    }
    return variant.type === 'string' ? 'Text' : `Option ${index + 1}`;
  }

  protected reshape(index: number): void {
    this.shape.set(index);
    this.changed.emit(undefined);
  }

  protected pick(chosen: string): void {
    this.changed.emit((this.active()?.enum ?? []).find((option) => String(option) === chosen));
  }

  protected type(text: string): void {
    this.changed.emit(text === '' ? undefined : this.active()?.type === 'integer' ? parseInt(text, 10) : parseFloat(text));
  }
}
