import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { inventoryLabel } from '@/lib/inventory/resolve';
import { MAX_EFFECTS, MAX_EFFECT_TARGET_LENGTH, MAX_MESSAGE_LENGTH } from '@/lib/pascal/custom-tool.types';
import { newDraftEffect, type DraftEffect } from '@/lib/pascal/tool-draft';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import {
  EFFECT_TARGET_PREFIXES,
  OUTCOME_STATES,
  slotIsCoupled,
  whenChoiceOf,
  withRefAt,
  type FileEffectField,
  type WhenChoice,
} from '@/lib/ui/custom-tools/effects';
import { wardrobeVantageName } from '@/lib/ui/custom-tools/vantage';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';

import { Icon } from '../../ui/icon';
import { ShownValue } from '../../ui/shown-value';
import { takenChoice } from '../../ui/taken-choice';
import { injectInventoryVantageItems } from '../inventory/inventory-data';
import {
  InventoryReferencePicker,
  ReferencePickerHeader,
  type InventoryReferenceForm,
} from '../inventory/inventory-reference-picker';
import { injectWardrobeVantageItems } from '../wardrobe/wardrobe-data';
import { WardrobeReferencePicker, type WardrobeReferenceForm } from '../wardrobe/wardrobe-reference-picker';
import { RawRefBadge } from './chip-parts';
import { FileEffectFields } from './file-effect-fields';
import { InterventionToggle } from './intervention-toggle';
import { InventoryEffectFields } from './inventory-effect-fields';
import { IssueLines } from './issue-lines';
import { WardrobeEffectFields } from './wardrobe-effect-fields';
import { WardrobeVantageSelect } from './wardrobe-vantage-select';
import { WorkbenchDraft } from './workbench-draft';

const KINDS: ReadonlyArray<{ value: DraftEffect['kind']; label: string }> = [
  { value: 'write', label: 'Write a value' },
  { value: 'wardrobe', label: 'Change the outfit' },
  { value: 'inventory', label: 'Change the inventory' },
  { value: 'log', label: 'Enter a log line' },
  { value: 'file', label: 'File a document' },
];

const VALUE_KINDS: ReadonlyArray<{ value: DraftEffect['valueKind']; label: string }> = [
  { value: 'expression', label: 'expression' },
  { value: 'literal-number', label: 'number' },
  { value: 'literal-boolean', label: 'true/false' },
];

const WHENS: ReadonlyArray<{ value: WhenChoice; label: string }> = [
  { value: 'always', label: 'every run' },
  ...OUTCOME_STATES.map((state) => ({ value: state, label: `outcome is ${state}` })),
];

/**
 * What a run writes back once the deal is done: a value, a change of outfit
 * or of what is carried, a line in the log, or a document filed. The port of
 * `SideEffectsSection`.
 */
@Component({
  selector: 'qt-side-effects-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FileEffectFields,
    Icon,
    InterventionToggle,
    InventoryEffectFields,
    InventoryReferencePicker,
    IssueLines,
    RawRefBadge,
    ReferencePickerHeader,
    ShownValue,
    WardrobeEffectFields,
    WardrobeReferencePicker,
    WardrobeVantageSelect,
  ],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="qt-card-title text-sm">Side effects</h2>
        <button
          type="button"
          class="qt-button qt-button-secondary qt-button-sm"
          [disabled]="full()"
          [attr.title]="full() ? 'At most ' + most + ' effects' : null"
          (click)="add()"
        ><qt-icon name="plus" class="w-3.5 h-3.5" /> Add effect ({{ rows().length }}/{{ most }})</button>
      </div>

      @if (hasWardrobe() || hasInventory()) {
        <qt-wardrobe-vantage-select
          [vantage]="bench.vantage()"
          [destinations]="bench.destinations()"
          [homeProjectName]="homeProjectName()"
          [browsing]="hasWardrobe() && hasInventory() ? 'both' : hasInventory() ? 'inventory' : 'wardrobe'"
          (changed)="bench.chooseVantage($event)"
        />
      }

      @if (rows().length === 0) {
        <p class="text-xs qt-text-secondary">
          None declared. An effect lets a roll record its consequences — tick a counter in the story’s state, note a fact on the rolling character’s sheet, put a garment on them or take one off, hand them an object or take one away, file a document — applied server-side as part of the deal, beyond any model’s power to fudge.
        </p>
      }

      @for (row of rows(); track row.effect.id) {
        @let effect = row.effect;
        <div class="qt-card p-3 space-y-2">
          <div class="flex items-center gap-2 flex-wrap text-sm">
            <label class="flex items-center gap-2">
              Kind
              <select #kind class="qt-select qt-select-sm" aria-label="Effect kind" (change)="setKind(effect, kind)">
                @for (one of kinds; track one.value) {
                  <option [value]="one.value" [selected]="one.value === effect.kind">{{ one.label }}</option>
                }
              </select>
            </label>
            <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside a component or a branch, and names itself -->
            <label class="flex items-center gap-2">
              When
              @if (row.verbatim !== null) {
                <qt-raw-ref-badge hint="This condition is richer than the form authors. Edit it in the raw JSON.">{{ row.verbatim }}</qt-raw-ref-badge>
              } @else {
                <select #when class="qt-select qt-select-sm" aria-label="When this effect applies" (change)="setWhen(effect, when)">
                  @for (one of whens; track one.value) {
                    <option [value]="one.value" [selected]="one.value === row.when">{{ one.label }}</option>
                  }
                </select>
              }
            </label>
            @if (bench.draft().intervention.enabled) {
              <qt-intervention-toggle
                [shown]="effect.intervene !== false"
                label="Show this effect in the hold dialog"
                (changed)="patch(effect.id, { intervene: $event ? undefined : false })"
              />
            }
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm ml-auto"
              title="Delete this effect"
              aria-label="Delete this effect"
              (click)="remove(effect.id)"
            ><qt-icon name="trash" class="w-4 h-4" /></button>
          </div>

          @switch (effect.kind) {
            @case ('log') {
              <div class="space-y-1 text-sm">
                <label class="flex flex-col gap-1">
                  Log line
                  <textarea
                    #line
                    rows="2"
                    class="qt-textarea w-full"
                    [class.qt-input-error]="row.errors.length > 0"
                    [value]="effect.log"
                    [attr.maxlength]="longestLine"
                    [placeholder]="examples.log"
                    aria-label="Log line"
                    (input)="patch(effect.id, { log: line.value })"
                  ></textarea>
                </label>
                <p class="qt-hint">{{ logHint }}</p>
              </div>
            }
            @case ('file') {
              <qt-file-effect-fields [effectId]="effect.id" [gesture]="effect.file" [faults]="row.fileFaults" (changed)="patchGesture(effect.id, 'file', $event)" />
            }
            @case ('inventory') {
              <qt-inventory-effect-fields
                [gesture]="effect.inventory"
                [hasErrors]="row.errors.length > 0"
                [bag]="bag"
                (changed)="patchGesture(effect.id, 'inventory', $event)"
                (choose)="picking.set({ effectId: effect.id, index: $event.index, highlightId: $event.highlightId })"
              />
            }
            @case ('wardrobe') {
              <qt-wardrobe-effect-fields
                [gesture]="effect.wardrobe"
                [hasErrors]="row.errors.length > 0"
                [pool]="pool"
                (changed)="patchGesture(effect.id, 'wardrobe', $event)"
                (choose)="picking.set({ effectId: effect.id, index: $event.index, highlightId: $event.highlightId })"
              />
            }
            @default {
              <div class="flex items-center gap-2 flex-wrap text-sm">
                <label class="flex items-center gap-2 flex-1 min-w-56">
                  Target
                  <input
                    #target
                    type="text"
                    class="qt-input flex-1 font-mono"
                    [class.qt-input-error]="row.errors.length > 0"
                    [value]="effect.target"
                    [attr.maxlength]="longestTarget"
                    placeholder="state.encounter.count"
                    aria-label="Effect target"
                    (input)="patch(effect.id, { target: target.value })"
                  />
                </label>
                @if (effect.target.trim() === '') {
                  <span class="flex gap-1">
                    @for (one of prefixes; track one.prefix) {
                      <button type="button" class="qt-button qt-button-ghost qt-button-sm font-mono" [attr.title]="one.title" (click)="patch(effect.id, { target: one.prefix })">{{ one.prefix }}</button>
                    }
                  </span>
                }
              </div>

              <div class="flex items-center gap-2 flex-wrap text-sm">
                <label class="flex items-center gap-2">
                  Value
                  <select #valueKind class="qt-select qt-select-sm" aria-label="Value kind" (change)="setValueKind(effect, valueKind)">
                    @for (one of valueKinds; track one.value) {
                      <option [value]="one.value" [selected]="one.value === effect.valueKind">{{ one.label }}</option>
                    }
                  </select>
                </label>
                @switch (effect.valueKind) {
                  @case ('literal-boolean') {
                    <select #answer class="qt-select qt-select-sm" aria-label="Boolean value" (change)="patch(effect.id, { value: takenChoice(answer, effect.value === 'true' ? 'true' : 'false') })">
                      <option value="true" [selected]="effect.value === 'true'">true</option>
                      <option value="false" [selected]="effect.value !== 'true'">false</option>
                    </select>
                  }
                  @case ('literal-number') {
                    <input
                      #figure
                      type="number"
                      step="any"
                      class="qt-input flex-1 min-w-48 font-mono"
                      [class.qt-input-error]="row.errors.length > 0"
                      [qtShownValue]="effect.value"
                      placeholder="1"
                      aria-label="Effect value"
                      (input)="patch(effect.id, { value: figure.value })"
                    />
                  }
                  @default {
                    <input
                      #expression
                      type="text"
                      class="qt-input flex-1 min-w-48 font-mono"
                      [class.qt-input-error]="row.errors.length > 0"
                      [value]="effect.value"
                      [placeholder]="examples.expression"
                      aria-label="Effect value"
                      (input)="patch(effect.id, { value: expression.value })"
                    />
                  }
                }
              </div>
            }
          }

          @if (row.errors.length + row.warnings.length > 0) {
            <qt-issue-lines class="space-y-2" [errors]="row.errors" [warnings]="row.warnings" />
          }
        </div>
      }

      <p class="qt-hint">
        Effects apply in order, after the outcome is chosen. A JSON string value is always an expression — quote literal prose: <code class="font-mono">'broken pick'</code>, never bare words. Expressions take + − × ÷, parentheses, and the same {{ examples.reference }} references as a message. An outfit change dresses or undresses the rolling character and nobody else; an item it cannot find is skipped and the rest still go on. An inventory change equips, sets down or picks up objects for the rolling character alone; an object it cannot find is skipped, and a gesture that would carry too many of a kind is skipped whole, before anything is made.
      </p>

      @if (picked(); as target) {
        @if (target.effect.kind === 'inventory') {
          <qt-inventory-reference-picker
            [vantage]="bench.vantage()"
            [action]="target.effect.inventory.action"
            [highlightId]="target.highlightId"
            [reference]="inventoryForm()"
            (referenceChanged)="inventoryForm.set($event)"
            (picked)="takeObject($event)"
            (closed)="picking.set(null)"
          >
            <qt-wardrobe-vantage-select
              qtReferencePickerHeader
              [vantage]="bench.vantage()"
              [destinations]="bench.destinations()"
              [homeProjectName]="homeProjectName()"
              browsing="inventory"
              (changed)="bench.chooseVantage($event)"
            />
          </qt-inventory-reference-picker>
        } @else if (target.effect.kind === 'wardrobe') {
          <qt-wardrobe-reference-picker
            [vantage]="bench.vantage()"
            [characterName]="characterName()"
            [action]="target.effect.wardrobe.action === 'clear_slot' ? undefined : target.effect.wardrobe.action"
            [slot]="slotOf(target.effect)"
            [highlightId]="target.highlightId"
            [reference]="wardrobeForm()"
            (referenceChanged)="wardrobeForm.set($event)"
            (picked)="takePiece($event)"
            (closed)="picking.set(null)"
          >
            <qt-wardrobe-vantage-select
              qtReferencePickerHeader
              [vantage]="bench.vantage()"
              [destinations]="bench.destinations()"
              [homeProjectName]="homeProjectName()"
              (changed)="bench.chooseVantage($event)"
            />
          </qt-wardrobe-reference-picker>
        }
      }
    </section>
  `,
})
export class SideEffectsSection {
  protected readonly bench = inject(WorkbenchDraft);

  protected readonly takenChoice = takenChoice;
  protected readonly most = MAX_EFFECTS;
  protected readonly longestLine = MAX_MESSAGE_LENGTH;
  protected readonly longestTarget = MAX_EFFECT_TARGET_LENGTH;
  protected readonly kinds = KINDS;
  protected readonly whens = WHENS;
  protected readonly valueKinds = VALUE_KINDS;
  protected readonly prefixes = EFFECT_TARGET_PREFIXES;
  protected readonly examples = {
    log: '{{character}} rolled {{roll}} against the lock.',
    expression: '{{state.encounter.count}} + 1',
    reference: '{{…}}',
  };
  protected readonly logHint =
    'Plain prose, a template like an outcome message: {{value}}, {{roll}}, {{params.x}}, {{state.path}} and friends ' +
    'are filled in when the deal is done. The line is entered in the ledger against this chat and the rolling ' +
    'character, where the log_grep and log_read tools may find it again.';

  protected readonly rows = computed(() =>
    this.bench.draft().effects.map((effect) => {
      const here = (field?: FileEffectField) =>
        this.bench.messages('error', (w) => w.section === 'effect' && w.id === effect.id && (!field || w.field === field));
      return {
        effect,
        when: whenChoiceOf(effect),
        verbatim: effect.when.kind === 'verbatim' ? JSON.stringify(effect.when.when) : null,
        errors: here(),
        warnings: this.bench.messages('warning', (w) => w.section === 'effect' && w.id === effect.id),
        fileFaults: new Set((['folder', 'title', 'content'] as const).filter((field) => here(field).length > 0)),
      };
    }),
  );
  protected readonly full = computed(() => this.rows().length >= MAX_EFFECTS);

  // Neither store is read until a row needs it.
  protected readonly hasWardrobe = computed(() => this.bench.draft().effects.some((effect) => effect.kind === 'wardrobe'));
  protected readonly hasInventory = computed(() => this.bench.draft().effects.some((effect) => effect.kind === 'inventory'));
  protected readonly pool = injectWardrobeVantageItems(() => (this.hasWardrobe() ? this.bench.vantage() : null));
  protected readonly bag = injectInventoryVantageItems(() => (this.hasInventory() ? this.bench.vantage() : null));

  protected readonly characterName = computed(() =>
    this.bench.vantage().kind === 'character' ? wardrobeVantageName(this.bench.vantage(), this.bench.destinations()) : null,
  );
  /** Named under a character's vantage, which leaves it out: the project whose store holds the file. */
  protected readonly homeProjectName = computed(() => {
    const home = this.bench.keptIn();
    if (this.bench.vantage().kind !== 'character' || !home) return null;
    const projects = this.bench.destinations()?.projects ?? [];
    return projects.find((project) => project.stores.some((store) => store.mountPointId === home))?.projectName ?? null;
  });

  /** The row a picker is open for. */
  protected readonly picking = signal<{ effectId: string; index: number; highlightId: string | null } | null>(null);
  protected readonly picked = computed(() => {
    const picking = this.picking();
    const effect = picking && this.bench.draft().effects.find((one) => one.id === picking.effectId);
    return effect ? { ...picking, effect } : null;
  });
  protected readonly wardrobeForm = signal<WardrobeReferenceForm>('title');
  protected readonly inventoryForm = signal<InventoryReferenceForm>('label');

  protected add(): void {
    this.bench.change((draft) => ({ ...draft, effects: [...draft.effects, newDraftEffect()] }));
  }

  protected remove(id: string): void {
    this.bench.change((draft) => ({ ...draft, effects: draft.effects.filter((effect) => effect.id !== id) }));
  }

  protected patch(id: string, partial: Partial<DraftEffect>): void {
    this.bench.change((draft) => ({
      ...draft,
      effects: draft.effects.map((effect) => (effect.id === id ? { ...effect, ...partial } : effect)),
    }));
  }

  protected patchGesture<K extends 'file' | 'inventory' | 'wardrobe'>(id: string, kind: K, partial: Partial<DraftEffect[K]>): void {
    this.bench.change((draft) => ({
      ...draft,
      effects: draft.effects.map((effect) => (effect.id === id ? { ...effect, [kind]: { ...effect[kind], ...partial } } : effect)),
    }));
  }

  protected setKind(effect: DraftEffect, select: HTMLSelectElement): void {
    this.patch(effect.id, { kind: takenChoice(select, effect.kind) as DraftEffect['kind'] });
  }

  protected setWhen(effect: DraftEffect, select: HTMLSelectElement): void {
    const choice = takenChoice(select, whenChoiceOf(effect)) as WhenChoice;
    this.patch(effect.id, { when: choice === 'always' ? { kind: 'always' } : { kind: 'outcome-state', state: choice } });
  }

  protected setValueKind(effect: DraftEffect, select: HTMLSelectElement): void {
    const valueKind = takenChoice(select, effect.valueKind) as DraftEffect['valueKind'];
    const value = valueKind === 'literal-boolean' ? 'true' : valueKind === 'literal-number' ? '' : effect.value;
    this.patch(effect.id, { valueKind, value });
  }

  /** The slot a pick must cover, where the two are bound together. */
  protected slotOf(effect: DraftEffect) {
    return slotIsCoupled(effect.wardrobe) ? effect.wardrobe.slot || null : null;
  }

  protected takeObject({ item, reference }: { item: ResolvedInventoryItem; reference: InventoryReferenceForm }): void {
    const target = this.picked();
    if (!target) return;
    const value = reference === 'id' ? item.id : inventoryLabel(item);
    this.patchGesture(target.effectId, 'inventory', { items: withRefAt(target.effect.inventory.items, target.index, value) });
  }

  protected takePiece({ item, reference }: { item: TierItem; reference: WardrobeReferenceForm }): void {
    const target = this.picked();
    if (!target) return;
    const value = reference === 'id' ? item.id : item.title;
    this.patchGesture(target.effectId, 'wardrobe', { items: withRefAt(target.effect.wardrobe.items, target.index, value) });
  }
}
