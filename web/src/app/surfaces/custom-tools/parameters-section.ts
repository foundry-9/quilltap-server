import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { MAX_PARAMETERS, isInventoryRef, isStateRef } from '@/lib/pascal/custom-tool.types';
import { findParameterReferences, renameParameterEverywhere, type DraftParameter } from '@/lib/pascal/tool-draft';
import { coerceIdentifier, newDraftParameter, parameterOfType } from '@/lib/ui/custom-tools/builder';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ShownValue } from '../../ui/shown-value';
import { takenChoice } from '../../ui/taken-choice';
import { RawRefBadge } from './chip-parts';
import { InterventionToggle } from './intervention-toggle';
import { putBack } from './put-back';
import { WorkbenchDraft } from './workbench-draft';

const TYPES: readonly DraftParameter['type'][] = ['number', 'integer', 'string', 'boolean'];

/** The tool's parameters: the caller's way to weight the roll. The port of the Parameters card of `BuilderForm`. */
@Component({
  selector: 'qt-parameters-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, InterventionToggle, RawRefBadge, ShownValue],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="qt-card-title text-sm">Parameters</h2>
        <button
          type="button"
          class="qt-button qt-button-secondary qt-button-sm"
          [disabled]="full()"
          [attr.title]="full() ? 'At most ' + most + ' parameters' : null"
          (click)="add()"
        ><qt-icon name="plus" class="w-3.5 h-3.5" /> Add parameter ({{ rows().length }}/{{ most }})</button>
      </div>

      @if (rows().length === 0) {
        <p class="text-xs qt-text-secondary">None declared. Parameters let the caller weight the roll — a bonus, a difficulty, a material.</p>
      }

      @for (row of rows(); track row.param.id) {
        @let param = row.param;
        <div class="qt-card p-3 space-y-2">
          <div class="flex items-center gap-2 flex-wrap">
            <input
              #name
              type="text"
              class="qt-input w-36 font-mono"
              [class.qt-input-error]="row.nameError"
              [value]="param.name"
              placeholder="bonus"
              aria-label="Parameter name"
              (input)="rename(param.id, name)"
              (blur)="settleRename(param.id)"
            />
            <select #type class="qt-select qt-select-sm" aria-label="Parameter type" (change)="retype(param, type)">
              @for (one of types; track one) {
                <option [value]="one" [selected]="one === param.type">{{ one }}</option>
              }
            </select>
            @if (bench.draft().intervention.enabled) {
              <qt-intervention-toggle
                [shown]="param.intervene !== false"
                [label]="'Show ' + (param.name || 'this parameter') + ' in the hold dialog'"
                (changed)="patch(param.id, { intervene: $event ? undefined : false })"
              />
            }
            <button
              type="button"
              class="qt-button qt-button-ghost qt-button-sm ml-auto"
              title="Delete this parameter"
              aria-label="Delete this parameter"
              (click)="remove(param)"
            ><qt-icon name="trash" class="w-4 h-4" /></button>
          </div>

          <div class="flex items-center gap-3 flex-wrap text-sm">
            <!-- eslint-disable-next-line @angular-eslint/template/label-has-associated-control -- the control is inside a branch, and the label names it -->
            <label class="flex items-center gap-2">
              Default
              @if (row.drawn; as drawn) {
                <qt-raw-ref-badge [hint]="drawn.hint">{{ drawn.text }}</qt-raw-ref-badge>
              } @else if (param.type === 'boolean') {
                <input #answer type="checkbox" class="qt-checkbox" [checked]="!!param.defaultValue" (change)="patch(param.id, { defaultValue: answer.checked })" />
              } @else if (param.type === 'string') {
                <input
                  #words
                  type="text"
                  class="qt-input w-28"
                  [class.qt-input-error]="row.defaultError"
                  [value]="row.defaultText"
                  (input)="patch(param.id, { defaultValue: words.value })"
                />
              } @else {
                <input
                  #figure
                  type="number"
                  [attr.step]="param.type === 'integer' ? 1 : 'any'"
                  class="qt-input w-28"
                  [class.qt-input-error]="row.defaultError"
                  [qtShownValue]="row.defaultText"
                  (input)="patch(param.id, { defaultValue: figure.value })"
                />
              }
            </label>
            @if (row.numeric) {
              <label class="flex items-center gap-2">
                Min
                <input #min type="number" step="any" class="qt-input w-24" [class.qt-input-error]="row.minError" [qtShownValue]="param.min" (input)="patch(param.id, { min: min.value })" />
              </label>
              <label class="flex items-center gap-2">
                Max
                <input #max type="number" step="any" class="qt-input w-24" [class.qt-input-error]="row.maxError" [qtShownValue]="param.max" (input)="patch(param.id, { max: max.value })" />
              </label>
            }
          </div>
          @if (row.nameError ?? row.defaultError ?? row.minError ?? row.maxError; as message) {
            <p class="text-xs qt-text-destructive">{{ message }}</p>
          }

          <input
            #about
            type="text"
            class="qt-input w-full text-sm"
            [value]="param.description"
            placeholder="What this parameter means, in the fiction (optional)"
            aria-label="Parameter description"
            (input)="patch(param.id, { description: about.value })"
          />
        </div>
      }
      <p class="qt-hint">Every parameter needs a default, so a bare invocation can still roll.</p>
    </section>
  `,
})
export class ParametersSection {
  protected readonly bench = inject(WorkbenchDraft);
  private readonly dialogs = inject(DialogService);

  protected readonly most = MAX_PARAMETERS;
  protected readonly types = TYPES;
  protected readonly rows = computed(() =>
    this.bench.draft().parameters.map((param) => {
      const error = (field: 'name' | 'default' | 'min' | 'max') =>
        this.bench.fault((w) => w.section === 'parameter' && w.id === param.id && w.field === field);
      return {
        param,
        numeric: param.type === 'number' || param.type === 'integer',
        drawn: drawnDefault(param),
        defaultText: String(param.defaultValue ?? ''),
        nameError: error('name'),
        defaultError: error('default'),
        minError: error('min'),
        maxError: error('max'),
      };
    }),
  );
  protected readonly full = computed(() => this.rows().length >= MAX_PARAMETERS);

  /** The names being typed over, by parameter: what the references still say. */
  private readonly renaming = new Map<string, string>();

  protected patch(id: string, partial: Partial<DraftParameter>): void {
    this.bench.change((draft) => ({
      ...draft,
      parameters: draft.parameters.map((p) => (p.id === id ? { ...p, ...partial } : p)),
    }));
  }

  protected add(): void {
    this.bench.change((draft) => ({ ...draft, parameters: [...draft.parameters, newDraftParameter()] }));
  }

  protected retype(param: DraftParameter, select: HTMLSelectElement): void {
    this.patch(param.id, parameterOfType(param, takenChoice(select, param.type) as DraftParameter['type']));
  }

  protected rename(id: string, field: HTMLInputElement): void {
    const before = this.bench.draft().parameters.find((p) => p.id === id)?.name ?? '';
    if (before !== '' && !this.renaming.has(id)) this.renaming.set(id, before);
    const name = coerceIdentifier(field.value);
    putBack(field, name);
    this.patch(id, { name });
  }

  /**
   * A new name is carried to everything that used the old one when the field
   * is left, so a half-typed one is not. While the field stands empty, or
   * holds another parameter's name, the references keep the old name and wait:
   * React writes them over with it, and they cannot be told apart afterwards.
   */
  protected settleRename(id: string): void {
    const from = this.renaming.get(id);
    if (from === undefined) return;
    const { parameters } = this.bench.draft();
    const to = parameters.find((p) => p.id === id)?.name;
    const others = parameters.filter((p) => p.id !== id).map((p) => p.name);
    if (to === '' || (to !== undefined && others.includes(to))) return;
    this.renaming.delete(id);
    // The old name is another's too, so what refers to it may mean that one.
    if (to === undefined || to === from || others.includes(from)) return;
    this.bench.change((draft) => renameParameterEverywhere(draft, from, to));
  }

  /** Deleting one that is used breaks loudly, and rewrites nothing (§4.2). */
  protected async remove(param: DraftParameter): Promise<void> {
    const name = this.renaming.get(param.id) ?? param.name;
    const references = name ? findParameterReferences(this.bench.draft(), name) : [];
    if (references.length > 0) {
      const listing = references.map((site) => `  • ${site}`).join('\n');
      const confirmed = await this.dialogs.confirm({
        body:
          `"${name}" is referenced here:\n${listing}\n\n` +
          'Deleting it will NOT rewrite those references — each flips to an error for you to resolve. Delete anyway?',
        confirmLabel: 'Delete parameter',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    this.renaming.delete(param.id);
    this.bench.change((draft) => ({ ...draft, parameters: draft.parameters.filter((p) => p.id !== param.id) }));
  }
}

/** A default drawn from somewhere when the tool is run, which the form shows and does not write. */
function drawnDefault({ defaultValue }: DraftParameter): { text: string; hint: string } | null {
  if (isStateRef(defaultValue)) {
    return {
      text: `$state: ${defaultValue.$state} → ${String(defaultValue.fallback)}`,
      hint: 'This default draws from persistent state. Edit $state references in the raw JSON.',
    };
  }
  if (isInventoryRef(defaultValue)) {
    return {
      text: `$inventory: ${defaultValue.$inventory} → ${String(defaultValue.fallback)}`,
      hint: 'This default draws from an object the rolling character carries. Edit $inventory references in the raw JSON.',
    };
  }
  return null;
}
