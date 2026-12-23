import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { defaultShadowLayer, formatShadow, parseShadow, type LengthPart, type Shadow, type ShadowLayer } from '@/lib/themes/engine/client';
import { moveItem } from '@/lib/themes/editor-model';

import { checkedOf } from '../dom';
import { InlineColour } from './colour-fields';
import { ValueControlBase } from './control';
import { ItemButtons } from './item-buttons';
import { LengthPartField } from './length-part-field';
import { TypedFrame, typedValue } from './typed-value';

const ZERO: LengthPart = { kind: 'number', number: 0, unit: '' };

const LENGTHS: ReadonlyArray<{ key: 'x' | 'y' | 'blur' | 'spread'; name: string; min?: number }> = [
  { key: 'x', name: 'Across' },
  { key: 'y', name: 'Down' },
  { key: 'blur', name: 'Blur', min: 0 },
  { key: 'spread', name: 'Spread' },
];

/** One layer of a shadow: its four lengths, its colour, and whether it is inset. The port of `ShadowLayerFields`. */
@Component({
  selector: 'qt-value-shadow-layer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InlineColour, LengthPartField],
  host: { class: 'block space-y-1 @container' },
  template: `
    <div class="grid gap-1 @sm:grid-cols-2">
      @for (field of LENGTHS; track field.key) {
        <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
        <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
          <span class="w-14 flex-shrink-0">{{ field.name }}</span>
          <qt-length-part-field
            [part]="layer()[field.key] ?? ZERO"
            [label]="label() + ', ' + field.name.toLowerCase()"
            [keywords]="false"
            [min]="field.min"
            (changed)="setLength(field.key, $event)"
          />
        </label>
      }
    </div>
    <div class="flex items-start gap-2 flex-wrap">
      <qt-inline-colour [value]="layer().color ?? 'currentcolor'" [label]="label() + ', colour'" (changed)="setColour($event)" />
      <label class="flex items-center gap-1 qt-text-xs qt-text-secondary pt-2">
        <input type="checkbox" [checked]="layer().inset" (change)="setInset(checkedOf($event))" />
        Inset
      </label>
    </div>
  `,
})
export class ShadowLayerFields {
  readonly layer = input.required<ShadowLayer>();
  readonly label = input.required<string>();
  readonly changed = output<ShadowLayer>();

  protected readonly LENGTHS = LENGTHS;
  protected readonly ZERO = ZERO;
  protected readonly checkedOf = checkedOf;

  protected setLength(key: 'x' | 'y' | 'blur' | 'spread', part: LengthPart): void {
    this.changed.emit({ ...this.layer(), [key]: part });
  }

  protected setColour(color: string): void {
    this.changed.emit({ ...this.layer(), color });
  }

  protected setInset(inset: boolean): void {
    this.changed.emit({ ...this.layer(), inset });
  }
}

/** A list of shadow layers, or none. The port of `ShadowControl` (`components/theme-editor/controls.tsx`). */
@Component({
  selector: 'qt-value-shadow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemButtons, ShadowLayerFields, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <div class="space-y-2">
          @if (shown.value.layers.length === 0) {
            <p class="qt-text-xs qt-text-muted">No shadow at all.</p>
          }
          @for (layer of shown.value.layers; track $index) {
            <fieldset class="border qt-border-default rounded p-2 space-y-1">
              <legend class="qt-text-label-xs px-1 flex items-center gap-2">
                Layer {{ $index + 1 }}
                <qt-item-buttons
                  [label]="nameOf($index)"
                  [index]="$index"
                  [count]="shown.value.layers.length"
                  (moved)="move($index, $event)"
                  (removed)="remove($index)"
                />
              </legend>
              <qt-value-shadow-layer [layer]="layer" [label]="nameOf($index)" (changed)="replace($index, $event)" />
            </fieldset>
          }
          <div class="flex gap-2 flex-wrap">
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="add()">Add a layer<span class="sr-only"> to {{ props().label }}</span></button>
            @if (shown.value.layers.length > 0) {
              <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="typed.set({ layers: [] })">No shadow<span class="sr-only"> for {{ props().label }}</span></button>
            }
          </div>
        </div>
      }
    </qt-typed-frame>
  `,
})
export class ShadowControl extends ValueControlBase {
  protected readonly typed = typedValue<Shadow>(this, parseShadow, formatShadow);

  protected nameOf(index: number): string {
    return `${this.props().label}, layer ${index + 1}`;
  }

  protected add(): void {
    this.typed.set({ layers: [...this.layers(), defaultShadowLayer()] });
  }

  protected move(index: number, by: number): void {
    this.typed.set({ layers: moveItem(this.layers(), index, by) });
  }

  protected remove(index: number): void {
    this.typed.set({ layers: this.layers().filter((_, i) => i !== index) });
  }

  protected replace(index: number, layer: ShadowLayer): void {
    this.typed.set({ layers: this.layers().map((other, i) => (i === index ? layer : other)) });
  }

  private layers(): readonly ShadowLayer[] {
    return this.typed.shown()?.value.layers ?? [];
  }
}
