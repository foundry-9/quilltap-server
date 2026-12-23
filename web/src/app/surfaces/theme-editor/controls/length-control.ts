import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import { collapseCorners, formatLengthList, parseLengthList, radiusCorners, type LengthPart } from '@/lib/themes/engine/client';

import { checkedOf } from '../dom';
import { ValueControlBase } from './control';
import { LengthPartField } from './length-part-field';
import { TypedFrame, typedValue } from './typed-value';

const CORNERS = ['top left', 'top right', 'bottom right', 'bottom left'] as const;

/** One to four lengths; a radius can be split into four corners. The port of `LengthControl`. */
@Component({
  selector: 'qt-length-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LengthPartField, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        @if (props().type === 'radius') {
          <div class="space-y-1 @container">
            @if (split()) {
              <div class="grid gap-1 @sm:grid-cols-2">
                @for (corner of CORNERS; track corner) {
                  <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside the component, and names itself -->
                  <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
                    <span class="w-20 flex-shrink-0">{{ corner }}</span>
                    <qt-length-part-field [part]="corners()[$index]" [label]="props().label + ', ' + corner" [min]="0" (changed)="setCorner($index, $event)" />
                  </label>
                }
              </div>
            } @else {
              <qt-length-part-field class="*:mb-1" [part]="shown.value[0]" [label]="props().label" [min]="0" (changed)="typed.set([$event])" />
            }
            <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
              <input type="checkbox" [checked]="split()" (change)="setApart(checkedOf($event))" />
              Each corner its own
            </label>
          </div>
        } @else {
          <div class="flex flex-wrap gap-2">
            @for (part of shown.value; track $index) {
              <qt-length-part-field
                [part]="part"
                [label]="shown.value.length > 1 ? props().label + ', part ' + ($index + 1) : props().label"
                (changed)="setPart($index, $event)"
              />
            }
          </div>
        }
      }
    </qt-typed-frame>
  `,
})
export class LengthControl extends ValueControlBase {
  protected readonly CORNERS = CORNERS;
  protected readonly checkedOf = checkedOf;
  protected readonly typed = typedValue<LengthPart[]>(this, (value) => parseLengthList(value), formatLengthList);

  private readonly apart = signal(false);
  private readonly parts = computed(() => this.typed.shown()?.value ?? []);
  protected readonly split = computed(() => this.apart() || this.parts().length > 1);
  protected readonly corners = computed(() => radiusCorners(this.parts()));

  protected setCorner(index: number, part: LengthPart): void {
    const next = [...this.corners()] as ReturnType<typeof radiusCorners>;
    next[index] = part;
    this.typed.set(collapseCorners(next));
  }

  protected setPart(index: number, part: LengthPart): void {
    this.typed.set(this.parts().map((other, i) => (i === index ? part : other)));
  }

  protected setApart(apart: boolean): void {
    this.apart.set(apart);
    if (!apart && this.parts().length > 1) this.typed.set([this.corners()[0]]);
  }
}
