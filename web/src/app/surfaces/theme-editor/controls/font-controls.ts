import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import {
  FONT_WEIGHT_KEYWORDS,
  formatFontStack,
  formatFontWeight,
  parseFontStack,
  parseFontWeight,
  type FontStack,
  type FontWeight,
} from '@/lib/themes/engine/client';
import { SYSTEM_FONT_STACKS, appendFamilies, draftFontWeights, moveItem, weightNumber } from '@/lib/themes/editor-model';

import { mintId, valueOf } from '../dom';
import { SelectValue } from '../select-value';
import { CommitText } from './commit-text';
import { DRAFT_RESOURCES, ValueControlBase } from './control';
import { ItemButtons } from './item-buttons';
import { TypedFrame, typedValue } from './typed-value';
import { WordSelect } from './word-select';

const SAMPLE_LINE = 'The butler, unflappable, set down the quill and tapped twice.';

/**
 * An ordered list of families, chosen from the draft's fonts, the system
 * stacks or typed in, with a sample. The port of `FontFamilyControl`
 * (`components/theme-editor/controls.tsx`).
 */
@Component({
  selector: 'qt-font-family-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommitText, ItemButtons, SelectValue, TypedFrame],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown(); as shown) {
        <div class="space-y-2">
          <ol class="space-y-1">
            @for (family of shown.value.families; track family + '-' + $index) {
              <li class="flex items-center gap-2 justify-between">
                <span class="qt-text-xs font-mono break-all">{{ $index + 1 }}. {{ family }}</span>
                <qt-item-buttons
                  [label]="family + ' in ' + props().label"
                  [index]="$index"
                  [count]="shown.value.families.length"
                  [removable]="shown.value.families.length > 1"
                  (moved)="move($index, $event)"
                  (removed)="remove($index)"
                />
              </li>
            }
          </ol>
          <div class="flex flex-wrap gap-2 items-center">
            <label [attr.for]="addId" class="qt-text-xs qt-text-secondary">Add</label>
            <select [id]="addId" class="qt-select qt-text-xs" qtSelectValue="" [attr.aria-label]="props().label + ', add a font'" (change)="choose(valueOf($event))">
              <option value="">Choose a font…</option>
              @if (resources().fonts.length > 0) {
                <optgroup label="This theme's fonts">
                  @for (font of resources().fonts; track font.family) {
                    <option [value]="'font:' + font.family">{{ font.family }}</option>
                  }
                </optgroup>
              }
              <optgroup label="Every system has these">
                @for (stack of SYSTEM_FONT_STACKS; track stack.label) {
                  <option [value]="'stack:' + $index">{{ stack.label }}</option>
                }
              </optgroup>
            </select>
            <qt-commit-text
              value=""
              [label]="props().label + ', add a family by name'"
              placeholder="Or type a family"
              [problem]="familyProblem"
              (committed)="addTyped($event)"
            />
          </div>
          <p class="qt-text-small border qt-border-default rounded px-2 py-1" [style.font-family]="written()">{{ SAMPLE_LINE }}</p>
        </div>
      }
    </qt-typed-frame>
  `,
})
export class FontFamilyControl extends ValueControlBase {
  protected readonly resources = inject(DRAFT_RESOURCES);
  protected readonly typed = typedValue<FontStack>(this, parseFontStack, formatFontStack);
  protected readonly SAMPLE_LINE = SAMPLE_LINE;
  protected readonly SYSTEM_FONT_STACKS = SYSTEM_FONT_STACKS;
  protected readonly addId = mintId('add-font');
  protected readonly valueOf = valueOf;

  protected readonly written = computed(() => {
    const shown = this.typed.shown();
    return shown ? formatFontStack(shown.value) : null;
  });
  protected readonly familyProblem = (text: string): string | null =>
    parseFontStack(text) ? null : `“${text}” is not a family name the atelier can write. It will not be added.`;

  protected choose(choice: string): void {
    if (choice.startsWith('font:')) this.add([choice.slice(5)]);
    else if (choice.startsWith('stack:')) this.add(SYSTEM_FONT_STACKS[Number(choice.slice(6))].families);
  }

  protected addTyped(text: string): void {
    const stack = parseFontStack(text);
    if (stack) this.add(stack.families);
  }

  protected move(index: number, by: number): void {
    this.typed.set({ families: moveItem(this.families(), index, by) });
  }

  protected remove(index: number): void {
    this.typed.set({ families: this.families().filter((_, i) => i !== index) });
  }

  private add(more: readonly string[]): void {
    this.typed.set({ families: appendFamilies(this.families(), more) });
  }

  private families(): readonly string[] {
    return this.typed.shown()?.value.families ?? [];
  }
}

const WEIGHT_NAMES: Readonly<Record<number, string>> = {
  100: 'Thin',
  200: 'Extra light',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semibold',
  700: 'Bold',
  800: 'Extra bold',
  900: 'Black',
};

/**
 * A select of the named and numeric weights, marking those the draft's font
 * in force declares. The port of `FontWeightControl`.
 */
@Component({
  selector: 'qt-font-weight-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TypedFrame, WordSelect],
  host: { class: 'block min-w-0 flex-1' },
  template: `
    <qt-typed-frame [typed]="typed" [control]="this">
      @if (typed.shown()) {
        <div class="space-y-1">
          <qt-word-select [class]="declared() ? '*:mb-1' : ''" [value]="current()" [label]="props().label + ' weight'" [words]="words()" [describe]="describe()" (changed)="choose($event)" />
          @if (declared(); as weights) {
            <p class="qt-text-xs qt-text-secondary">The theme’s “{{ props().familyInForce }}” declares {{ weights.join(', ') }}; others are imitated by the browser.</p>
          }
        </div>
      }
    </qt-typed-frame>
  `,
})
export class FontWeightControl extends ValueControlBase {
  private readonly resources = inject(DRAFT_RESOURCES);
  protected readonly typed = typedValue<FontWeight>(this, parseFontWeight, formatFontWeight);

  protected readonly declared = computed(() => draftFontWeights(this.resources(), this.props().familyInForce ?? null));
  protected readonly current = computed(() => {
    const shown = this.typed.shown();
    return shown ? formatFontWeight(shown.value) : '';
  });
  protected readonly words = computed(() => {
    const words: string[] = [...FONT_WEIGHT_KEYWORDS, ...Object.keys(WEIGHT_NAMES)];
    return words.includes(this.current()) ? words : [...words, this.current()];
  });
  protected readonly describe = computed(() => {
    const declared = this.declared();
    return (word: string): string => {
      const number = weightNumber(word);
      const name = /^\d+$/.test(word) ? `${word} ${WEIGHT_NAMES[Number(word)] ?? ''}`.trim() : word;
      return declared && number !== null && declared.includes(number) ? `${name} — the theme's font has it` : name;
    };
  });

  protected choose(word: string): void {
    const weight = parseFontWeight(word);
    if (weight) this.typed.set(weight);
  }
}
