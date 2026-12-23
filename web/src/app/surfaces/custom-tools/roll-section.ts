import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { MAX_DICE_COUNT, MAX_DIE_SIDES, MIN_DIE_SIDES, parseDiceNotation } from '@/lib/pascal/dice-notation';
import { numericParamNames, type DraftRollRange, type ToolDraft } from '@/lib/pascal/tool-draft';
import { describeRollRange } from '@/lib/ui/custom-tools/builder';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { SegmentedRadioGroup, type SegmentedOption } from '../../ui/segmented-radio-group';
import { ToolFieldIntervention } from './intervention-toggle';
import { NumberOrParamField } from './number-or-param-field';
import { WorkbenchDraft } from './workbench-draft';

const FORMS: SegmentedOption<ToolDraft['rollForm']>[] = [
  { value: 'range', label: 'Range' },
  { value: 'dice', label: 'Dice' },
  { value: 'inventory', label: 'From an object' },
];

const RANGE_FIELDS = [
  { field: 'min', label: 'Min', fallback: '0' },
  { field: 'max', label: 'Max', fallback: '1' },
  { field: 'multiplier', label: 'Multiplier', fallback: '×1' },
  { field: 'offset', label: 'Offset', fallback: '+0' },
] as const;

/** What is rolled: a draw from a range, dice, or the dice an object names. The port of the roll card of `BuilderForm`. */
@Component({
  selector: 'qt-roll-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NumberOrParamField, SegmentedRadioGroup, ToolFieldIntervention],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="qt-card-title text-sm flex items-center gap-2">
          The roll
          <qt-tool-field-intervention field="roll" label="Show the roll in the hold dialog" />
        </h2>
        <qt-segmented-radio-group
          class="flex rounded overflow-hidden border qt-border-default"
          ariaLabel="Roll form"
          [options]="forms"
          [value]="draft().rollForm"
          [optionClass]="optionClass"
          (selected)="bench.patch({ rollForm: $event })"
        />
      </div>

      @switch (draft().rollForm) {
        @case ('inventory') {
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <input
                #path
                type="text"
                class="qt-input w-64 font-mono"
                [class.qt-input-error]="inventoryError()"
                [value]="draft().rollInventory.path"
                placeholder="sword.metadata.damage"
                aria-label="Object and metadata key"
                (input)="patchInventory({ path: path.value })"
              />
              <span class="text-sm qt-text-secondary">else</span>
              <input
                #otherwise
                type="text"
                class="qt-input w-24 font-mono"
                [class.qt-input-error]="inventoryError()"
                [value]="draft().rollInventory.fallback"
                placeholder="1d4"
                aria-label="Fallback dice"
                (input)="patchInventory({ fallback: otherwise.value })"
              />
            </div>
            @if (inventoryError(); as message) {
              <p class="text-xs qt-text-destructive">{{ message }}</p>
            } @else {
              <p class="qt-hint">
                Rolls the dice an object the rolling character carries names in its metadata — a sword whose metadata.damage reads “2d6” rolls 2d6. The object is found by id, title or name; when it is absent, or its value is not dice notation, the fallback is rolled instead.
              </p>
            }
          </div>
        }
        @case ('dice') {
          <div class="space-y-1">
            <input
              #dice
              type="text"
              class="qt-input w-40 font-mono"
              [class.qt-input-error]="diceError()"
              [value]="draft().rollDice"
              placeholder="3d6+2"
              aria-label="Dice notation"
              (input)="bench.patch({ rollDice: dice.value })"
            />
            @if (diceReadout(); as words) {
              <p class="qt-hint">{{ words }}</p>
            } @else {
              <p class="text-xs qt-text-destructive">Dice notation like “3d6+2” or “1d20” ({{ limits.fewestSides }}–{{ limits.mostSides }} sides, 1–{{ limits.mostDice }} dice).</p>
            }
            <p class="qt-hint">Dice carry their own modifier; the range transform does not apply.</p>
          </div>
        }
        @default {
          <div class="space-y-2">
            <div class="grid grid-cols-2 gap-3">
              @for (row of rangeRows(); track row.field) {
                <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside a component or a branch, and names itself -->
                <label class="flex items-center justify-between gap-2 text-sm">
                  {{ row.label }}
                  <qt-number-or-param-field
                    [value]="draft().rollRange[row.field]"
                    [paramNames]="numericNames()"
                    [placeholder]="row.fallback"
                    [hasError]="row.error !== null"
                    [label]="row.label"
                    (changed)="patchRange(row.field, $event)"
                  />
                </label>
              }
            </div>
            <label class="flex items-center gap-2 text-sm">
              <input #round type="checkbox" class="qt-checkbox" [checked]="draft().rollRange.round" (change)="patchRange('round', round.checked)" />
              Round the final value
            </label>
            @if (draft().intervention.enabled) {
              <div class="flex items-center gap-2 text-sm">
                Final value after the multiplier, offset and rounding
                <qt-tool-field-intervention field="value" label="Show the final value in the hold dialog" />
              </div>
            }
            @if (rangeError(); as message) {
              <p class="text-xs qt-text-destructive">{{ message }}</p>
            }
            <p class="qt-hint">{{ rangeReadout() }}</p>
          </div>
        }
      }
    </section>
  `,
})
export class RollSection {
  protected readonly bench = inject(WorkbenchDraft);
  protected readonly draft = this.bench.draft;

  protected readonly forms = FORMS;
  protected readonly optionClass = segmentedButtonClass('sm');
  protected readonly limits = { fewestSides: MIN_DIE_SIDES, mostSides: MAX_DIE_SIDES, mostDice: MAX_DICE_COUNT };

  protected readonly numericNames = computed(() => numericParamNames(this.draft()));
  protected readonly diceError = computed(() => this.bench.fault((w) => w.section === 'roll' && w.field === 'dice'));
  protected readonly inventoryError = computed(() => this.bench.fault((w) => w.section === 'roll' && w.field === 'inventory'));
  protected readonly rangeRows = computed(() =>
    RANGE_FIELDS.map((row) => ({ ...row, error: this.bench.fault((w) => w.section === 'roll' && w.field === row.field) })),
  );
  protected readonly rangeError = computed(() => this.rangeRows().find((row) => row.error !== null)?.error ?? null);
  protected readonly rangeReadout = computed(() => describeRollRange(this.draft().rollRange));

  protected readonly diceReadout = computed(() => {
    const dice = parseDiceNotation(this.draft().rollDice.trim());
    if (!dice) return null;
    const { count, sides, modifier } = dice;
    const carried = modifier === 0 ? '' : `, ${modifier > 0 ? '+' : '−'}${Math.abs(modifier)}`;
    return `${count} ${count === 1 ? 'die' : 'dice'}, ${sides} sides${carried} — totals ${count + modifier}–${count * sides + modifier}`;
  });

  protected patchRange<K extends keyof DraftRollRange>(field: K, value: DraftRollRange[K]): void {
    this.bench.change((draft) => ({ ...draft, rollRange: { ...draft.rollRange, [field]: value } }));
  }

  protected patchInventory(partial: Partial<ToolDraft['rollInventory']>): void {
    this.bench.change((draft) => ({ ...draft, rollInventory: { ...draft.rollInventory, ...partial } }));
  }
}
