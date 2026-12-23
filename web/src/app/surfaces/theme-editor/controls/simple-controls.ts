import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import {
  DURATION_UNITS,
  formatBlur,
  formatDuration,
  formatImage,
  formatNumber,
  formatOpacity,
  formatZIndex,
  opacityFraction,
  parseBlur,
  parseDuration,
  parseImage,
  parseOpacity,
  parseZIndex,
  type Blur,
  type ImageValue,
  type LengthPart,
  type Quantity,
} from '@/lib/themes/engine/client';

import { checkedOf, valueOf } from '../dom';
import { SelectValue } from '../select-value';
import { DRAFT_RESOURCES, ValueControlBase } from './control';
import { EasingField } from './easing-field';
import { LengthPartField } from './length-part-field';
import { NumberField } from './number-field';
import { QuantityFields } from './quantity-fields';
import { TypedFrame, typedValue } from './typed-value';
import { WordSelect } from './word-select';

// The controls with one or two fields each, all ports of the control of the
// same name in `components/theme-editor/controls.tsx`.

/** A select of the words a keyword (or font style) may be. */
@Component({
  selector: 'qt-keyword-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TypedFrame, WordSelect],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <qt-word-select [value]="shown.value" [label]="props().label + ' choice'" [words]="words()" (changed)="typed.set($event)" class="*:mb-1" />
      }
    </qt-typed-frame>
  `,
})
export class KeywordControl extends ValueControlBase {
  protected readonly words = computed(() => this.props().options ?? []);
  protected readonly typed = typedValue<string>(
    this,
    (value) => (this.words().includes(value.trim()) ? value.trim() : null),
    (word) => word,
  );
}

/** A number with ms or s. */
@Component({
  selector: 'qt-duration-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QuantityFields, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <qt-quantity-fields [quantity]="shown.value" [label]="props().label" [units]="DURATION_UNITS" (changed)="typed.set($event)" />
      }
    </qt-typed-frame>
  `,
})
export class DurationControl extends ValueControlBase {
  protected readonly DURATION_UNITS = DURATION_UNITS;
  protected readonly typed = typedValue<Quantity>(this, parseDuration, formatDuration);
}

const OPACITY_UNITS = ['', '%'] as const;

/** A number from 0 to 1, or a percent, with a slider beside it. */
@Component({
  selector: 'qt-opacity-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NumberField, TypedFrame, WordSelect],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <span class="flex items-center gap-2 flex-wrap">
          <qt-number-field
            [value]="shown.value.number"
            [label]="props().label + ', amount'"
            [min]="0"
            [max]="percent() ? 100 : 1"
            [step]="percent() ? 1 : 0.01"
            (changed)="typed.set({ number: $event, unit: shown.value.unit })"
          />
          <qt-word-select [value]="shown.value.unit" [label]="props().label + ', written as'" [words]="OPACITY_UNITS" [describe]="describe" (changed)="writeAs($event)" />
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            class="flex-1 min-w-24"
            [value]="slider()"
            [attr.aria-label]="props().label + ', slider'"
            (input)="slide(valueOf($event))"
          />
        </span>
      }
    </qt-typed-frame>
  `,
})
export class OpacityControl extends ValueControlBase {
  protected readonly OPACITY_UNITS = OPACITY_UNITS;
  protected readonly valueOf = valueOf;
  protected readonly typed = typedValue<Quantity>(this, parseOpacity, formatOpacity);

  protected readonly percent = computed(() => this.typed.shown()?.value.unit === '%');
  private readonly fraction = computed(() => {
    const shown = this.typed.shown();
    return shown ? opacityFraction(shown.value) : 0;
  });
  protected readonly slider = computed(() => Math.round(this.fraction() * 100));

  protected readonly describe = (unit: string): string => (unit === '%' ? 'percent' : 'fraction of 1');

  protected writeAs(unit: string): void {
    this.typed.set(this.quantity(this.fraction(), unit === '%'));
  }

  protected slide(position: string): void {
    this.typed.set(this.quantity(Number(position) / 100, this.percent()));
  }

  private quantity(fraction: number, percent: boolean): Quantity {
    return percent ? { number: Math.round(fraction * 1000) / 10, unit: '%' } : { number: Math.round(fraction * 1000) / 1000, unit: '' };
  }
}

const DEFAULT_BLUR: LengthPart = { kind: 'number', number: 8, unit: 'px' };

/** `none`, or a length inside `blur()`. */
@Component({
  selector: 'qt-blur-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LengthPartField, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <span class="flex items-center gap-2 flex-wrap">
          <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
            <input type="checkbox" [checked]="shown.value.kind === 'none'" (change)="setNone(checkedOf($event))" />
            No blur<span class="sr-only"> for {{ props().label }}</span>
          </label>
          @if (length(); as part) {
            <qt-length-part-field [part]="part" [label]="props().label + ' blur'" [keywords]="false" [min]="0" (changed)="typed.set({ kind: 'blur', length: $event })" />
          }
        </span>
      }
    </qt-typed-frame>
  `,
})
export class BlurControl extends ValueControlBase {
  protected readonly checkedOf = checkedOf;
  protected readonly typed = typedValue<Blur>(this, parseBlur, formatBlur);
  protected readonly length = computed(() => {
    const blur = this.typed.shown()?.value;
    return blur?.kind === 'blur' ? blur.length : null;
  });

  protected setNone(none: boolean): void {
    this.typed.set(none ? { kind: 'none' } : { kind: 'blur', length: DEFAULT_BLUR });
  }
}

/** `none` or one of the draft's images, with a thumbnail. */
@Component({
  selector: 'qt-image-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectValue, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown()) {
        <div class="flex items-center gap-2 flex-wrap">
          <select class="qt-select qt-text-xs" [qtSelectValue]="current()" [attr.aria-label]="props().label + ' image'" (change)="choose(valueOf($event))">
            <option value="">None</option>
            @for (image of resources().images; track image.path) {
              <option [value]="image.path">{{ image.path }}</option>
            }
            @if (current() !== '' && !known()) {
              <option [value]="current()">{{ current() }} (not in this draft)</option>
            }
          </select>
          @if (known()?.url; as url) {
            <img [src]="url" [alt]="'Thumbnail of ' + current()" class="h-10 w-16 object-cover rounded border qt-border-default" />
          } @else if (resources().images.length === 0) {
            <span class="qt-text-xs qt-text-muted">This draft holds no images yet.</span>
          }
        </div>
      }
    </qt-typed-frame>
  `,
})
export class ImageControl extends ValueControlBase {
  protected readonly valueOf = valueOf;
  protected readonly resources = inject(DRAFT_RESOURCES);
  protected readonly typed = typedValue<ImageValue>(this, parseImage, formatImage);
  protected readonly current = computed(() => {
    const image = this.typed.shown()?.value;
    return image?.kind === 'file' ? image.path : '';
  });
  protected readonly known = computed(() => this.resources().images.find((image) => image.path === this.current()));

  protected choose(path: string): void {
    this.typed.set(path === '' ? { kind: 'none' } : { kind: 'file', path });
  }
}

/** An integer, or `auto`. */
@Component({
  selector: 'qt-z-index-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NumberField, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <span class="flex items-center gap-2 flex-wrap">
          <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
            <input type="checkbox" [checked]="shown.value.kind === 'auto'" (change)="setAuto(checkedOf($event))" />
            Auto<span class="sr-only"> for {{ props().label }}</span>
          </label>
          @if (shown.value.kind === 'number') {
            <qt-number-field [value]="shown.value.number" [label]="props().label + ', layer'" [integer]="true" [step]="1" (changed)="typed.set({ kind: 'number', number: $event })" />
          }
        </span>
      }
    </qt-typed-frame>
  `,
})
export class ZIndexControl extends ValueControlBase {
  protected readonly checkedOf = checkedOf;
  protected readonly typed = typedValue(this, parseZIndex, formatZIndex);

  protected setAuto(auto: boolean): void {
    this.typed.set(auto ? { kind: 'auto' } : { kind: 'number', number: 0 });
  }
}

/** A plain number (a primitive of type number). */
@Component({
  selector: 'qt-number-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NumberField, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <qt-number-field class="*:mb-1" [value]="shown.value" [label]="props().label + ', number'" (changed)="typed.set($event)" />
      }
    </qt-typed-frame>
  `,
})
export class NumberControl extends ValueControlBase {
  protected readonly typed = typedValue<number>(
    this,
    (value) => (/^-?(\d+\.?\d*|\.\d+)$/.test(value.trim()) ? Number(value.trim()) : null),
    formatNumber,
  );
}

/** A timing function (a primitive of type easing), with the keywords offered. */
@Component({
  selector: 'qt-easing-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EasingField],
  host: { class: 'contents' },
  template: `<qt-easing-field [value]="props().value" [label]="props().label + ' value'" (committed)="committed.emit($event)" />`,
})
export class EasingControl extends ValueControlBase {}
