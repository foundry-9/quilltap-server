import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { DURATION_UNITS, formatTransition, parseTransition, type Quantity, type Transition, type TransitionLayer } from '@/lib/themes/engine/client';
import { moveItem } from '@/lib/themes/editor-model';

import { CommitText } from './commit-text';
import { ValueControlBase } from './control';
import { EasingField } from './easing-field';
import { ItemButtons } from './item-buttons';
import { QuantityFields } from './quantity-fields';
import { TypedFrame, typedValue } from './typed-value';

const NO_DELAY: Quantity = { number: 0, unit: 'ms' };

/** Why `text` is not a property's name, or null when it is. */
const propertyProblem = (text: string): string | null =>
  /^-?[A-Za-z_][\w-]*$/.test(text) ? null : `“${text}” is not a property name. It will not be applied.`;

/** One transition: its property, duration, easing and delay. The port of `TransitionLayerFields`. */
@Component({
  selector: 'qt-transition-layer-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommitText, EasingField, QuantityFields],
  host: { class: 'block @container' },
  template: `
    <div class="grid gap-1 @sm:grid-cols-2">
      <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
      <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
        <span class="w-16 flex-shrink-0">Property</span>
        <qt-commit-text [value]="layer().property" [label]="label() + ', property'" [problem]="propertyProblem" (committed)="patch({ property: $event })" />
      </label>
      <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
      <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
        <span class="w-16 flex-shrink-0">Duration</span>
        <qt-quantity-fields [quantity]="layer().duration" [label]="label() + ', duration'" [units]="DURATION_UNITS" (changed)="patch({ duration: $event })" />
      </label>
      <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
      <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
        <span class="w-16 flex-shrink-0">Easing</span>
        <qt-easing-field [value]="layer().easing ?? 'ease'" [label]="label() + ', easing'" (committed)="patch({ easing: $event })" />
      </label>
      <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
      <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
        <span class="w-16 flex-shrink-0">Delay</span>
        <qt-quantity-fields [quantity]="layer().delay ?? NO_DELAY" [label]="label() + ', delay'" [units]="DURATION_UNITS" (changed)="setDelay($event)" />
      </label>
    </div>
  `,
})
export class TransitionLayerFields {
  readonly layer = input.required<TransitionLayer>();
  readonly label = input.required<string>();
  readonly changed = output<TransitionLayer>();

  protected readonly DURATION_UNITS = DURATION_UNITS;
  protected readonly NO_DELAY = NO_DELAY;
  protected readonly propertyProblem = propertyProblem;

  protected patch(part: Partial<TransitionLayer>): void {
    this.changed.emit({ ...this.layer(), ...part });
  }

  /** A delay of nothing is left out of the value. */
  protected setDelay(delay: Quantity): void {
    const { delay: _old, ...rest } = this.layer();
    this.changed.emit(delay.number === 0 ? rest : { ...rest, delay });
  }
}

/** A list of transitions. The port of `TransitionControl` (`components/theme-editor/controls.tsx`). */
@Component({
  selector: 'qt-transition-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemButtons, TransitionLayerFields, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <div class="space-y-2">
          @if (shown.value.layers.length === 0) {
            <p class="qt-text-xs qt-text-muted">No transition: changes land at once.</p>
          }
          @for (layer of shown.value.layers; track $index) {
            <fieldset class="border qt-border-default rounded p-2">
              <legend class="qt-text-label-xs px-1 flex items-center gap-2">
                Transition {{ $index + 1 }}
                <qt-item-buttons
                  [label]="nameOf($index)"
                  [index]="$index"
                  [count]="shown.value.layers.length"
                  (moved)="move($index, $event)"
                  (removed)="remove($index)"
                />
              </legend>
              <qt-transition-layer-fields [layer]="layer" [label]="nameOf($index)" (changed)="replace($index, $event)" />
            </fieldset>
          }
          <div class="flex gap-2 flex-wrap">
            <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="add()">Add a transition<span class="sr-only"> to {{ props().label }}</span></button>
            @if (shown.value.layers.length > 0) {
              <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="typed.set({ layers: [] })">No transition<span class="sr-only"> for {{ props().label }}</span></button>
            }
          </div>
        </div>
      }
    </qt-typed-frame>
  `,
})
export class TransitionControl extends ValueControlBase {
  protected readonly typed = typedValue<Transition>(this, parseTransition, formatTransition);

  protected nameOf(index: number): string {
    return `${this.props().label}, transition ${index + 1}`;
  }

  protected add(): void {
    this.typed.set({ layers: [...this.layers(), { property: 'all', duration: { number: 150, unit: 'ms' }, easing: 'ease' }] });
  }

  protected move(index: number, by: number): void {
    this.typed.set({ layers: moveItem(this.layers(), index, by) });
  }

  protected remove(index: number): void {
    this.typed.set({ layers: this.layers().filter((_, i) => i !== index) });
  }

  protected replace(index: number, layer: TransitionLayer): void {
    this.typed.set({ layers: this.layers().map((other, i) => (i === index ? layer : other)) });
  }

  private layers(): readonly TransitionLayer[] {
    return this.typed.shown()?.value.layers ?? [];
  }
}
