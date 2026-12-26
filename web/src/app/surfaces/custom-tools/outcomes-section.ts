import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { MAX_MESSAGE_LENGTH, MAX_OUTCOMES, type OutcomeState } from '@/lib/pascal/custom-tool.types';
import { issuesAt, nextDraftId, type DraftCondition, type DraftOutcome } from '@/lib/pascal/tool-draft';
import {
  OUTCOME_STATE_OPTIONS,
  describeConditionSlot,
  isConditionKeyEdit,
  newCondition,
  sameConditionSlot,
} from '@/lib/ui/custom-tools/conditions';

import { Icon } from '../../ui/icon';
import { SegmentedRadioGroup } from '../../ui/segmented-radio-group';
import { ConditionChip } from './condition-chip';
import { ChipList, ConditionGroups } from './condition-groups';
import { ToolFieldIntervention } from './intervention-toggle';
import { IssueLines } from './issue-lines';
import { MessageEditor } from './message-editor';
import { WorkbenchDraft } from './workbench-draft';

/** The chosen state wears its color; the others, still choices, are outlined and never dimmed (#1042). */
const stateClass = (state: OutcomeState, selected: boolean): string =>
  selected ? (OUTCOME_STATE_OPTIONS.find((option) => option.state === state)?.badge ?? '') : 'qt-badge qt-badge-outline';

/** One row of the table: when it wins, how it went, and what is said. */
@Component({
  selector: 'qt-outcome-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConditionChip, ConditionGroups, Icon, IssueLines, MessageEditor, SegmentedRadioGroup],
  host: { class: 'block' },
  template: `
    @let row = outcome();
    <div [class]="rowClass()">
      <div class="flex items-center gap-2">
        <span class="text-xs qt-text-secondary font-mono w-6">{{ isTail() ? '∞' : index() + 1 }}</span>
        @if (isTail()) {
          <span class="text-sm italic" title="The mandatory catch-all: every roll lands somewhere">otherwise</span>
        } @else {
          <span class="text-sm">when…</span>
        }

        <div class="ml-auto flex items-center gap-1">
          @if (!isTail()) {
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Move up" [disabled]="index() === 0" [attr.aria-label]="'Move outcome ' + (index() + 1) + ' up'" (click)="move(-1)">
              <qt-icon name="chevron-down" class="w-3.5 h-3.5 rotate-180" />
            </button>
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Move down" [disabled]="index() >= count() - 2" [attr.aria-label]="'Move outcome ' + (index() + 1) + ' down'" (click)="move(1)">
              <qt-icon name="chevron-down" class="w-3.5 h-3.5" />
            </button>
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Delete this outcome" [attr.aria-label]="'Delete outcome ' + (index() + 1)" (click)="remove()">
              <qt-icon name="trash" class="w-3.5 h-3.5" />
            </button>
          }
        </div>
      </div>

      @if (!isTail()) {
        <div class="space-y-1 pl-6">
          <qt-condition-groups [conditions]="row.conditions" (joined)="chips.join($event)">
            <ng-template #chip let-condition>
              <qt-condition-chip
                [condition]="condition"
                [hasError]="faulty().has(condition.id)"
                (edited)="chips.edit(condition.id, $event)"
                (removed)="chips.remove(condition.id)"
              />
            </ng-template>
          </qt-condition-groups>
          @if (chips.notice(); as notice) {
            <p class="text-xs qt-text-destructive">{{ notice }}</p>
          }
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="addCondition()"><qt-icon name="plus" class="w-3 h-3" /> add condition</button>
        </div>
      }

      <div class="flex items-center gap-2 flex-wrap">
        <qt-segmented-radio-group class="flex gap-1" ariaLabel="Outcome state" [options]="states" [value]="row.state" [optionClass]="stateClass" (selected)="patch({ state: $event })" />
      </div>

      <qt-outcome-message-editor [message]="row.message" (changed)="patch({ message: $event })" />

      @if (bench.draft().llmEnabled || row.brief !== '') {
        <div class="space-y-1">
          <textarea
            #brief
            rows="2"
            class="qt-textarea w-full text-sm"
            [value]="row.brief"
            [attr.maxlength]="longest"
            [placeholder]="briefExample"
            aria-label="Outcome brief for the LLM consult"
            (input)="patch({ brief: brief.value })"
          ></textarea>
          <p class="qt-hint">
            Optional. When no row tests the consult’s answer, the table is dealt first and the model is simply told this, rather than asked to work the verdict out for itself.
          </p>
        </div>
      }

      @if (errors().length + warnings().length > 0) {
        <qt-issue-lines class="space-y-2" [errors]="errors()" [warnings]="warnings()" />
      }
    </div>
  `,
})
export class OutcomeRow {
  readonly outcome = input.required<DraftOutcome>();
  readonly index = input.required<number>();
  readonly count = input.required<number>();

  protected readonly bench = inject(WorkbenchDraft);
  protected readonly longest = MAX_MESSAGE_LENGTH;
  protected readonly states = OUTCOME_STATE_OPTIONS.map(({ state, label }) => ({ value: state, label }));
  protected readonly stateClass = stateClass;
  protected readonly briefExample =
    "Brief for the consult's narrator — the verdict this row means, e.g. “Report that the signal is definitively confirmed.” Quote it in the prompt as {{outcome.brief}}.";

  /** The last row: it catches every roll no other row did, and can be neither moved nor deleted. */
  protected readonly isTail = computed(() => this.index() === this.count() - 1);
  protected readonly errors = computed(() => {
    const { id } = this.outcome();
    return this.bench.messages(
      'error',
      (where) => (where.section === 'outcome' || where.section === 'message' || where.section === 'brief') && where.id === id,
    );
  });
  protected readonly warnings = computed(() => {
    const { id } = this.outcome();
    return this.bench.messages('warning', (where) => (where.section === 'message' || where.section === 'brief') && where.id === id);
  });
  protected readonly faulty = computed(() => {
    const { id } = this.outcome();
    const faults = issuesAt(this.bench.issues(), 'error', (where) => where.section === 'outcome' && where.id === id);
    return new Set(faults.map((issue) => (issue.where.section === 'outcome' ? issue.where.conditionId : undefined)));
  });
  protected readonly rowClass = computed(() => {
    const { id, state } = this.outcome();
    const lit = this.bench.litOutcomeId() === id ? 'qt-highlight' : '';
    return `qt-pascal-result qt-pascal-result--${state} qt-card p-3 space-y-2 ${this.errors().length > 0 ? 'qt-input-error border' : ''} ${lit}`;
  });

  protected readonly chips = new ChipList<DraftCondition>({
    read: () => this.bench.draft().outcomes.find((one) => one.id === this.outcome().id)?.conditions ?? [],
    write: (conditions) => this.patch({ conditions }),
    sameSlot: sameConditionSlot,
    describe: describeConditionSlot,
    isKeyEdit: isConditionKeyEdit,
  });

  protected patch(partial: Partial<DraftOutcome>): void {
    const { id } = this.outcome();
    this.setOutcomes((outcomes) => outcomes.map((one) => (one.id === id ? { ...one, ...partial } : one)));
  }

  protected addCondition(): void {
    this.chips.add(newCondition(this.outcome().conditions));
  }

  protected remove(): void {
    const { id } = this.outcome();
    this.setOutcomes((outcomes) => outcomes.filter((one) => one.id !== id));
  }

  protected move(by: -1 | 1): void {
    const { id } = this.outcome();
    this.setOutcomes((outcomes) => {
      const from = outcomes.findIndex((one) => one.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= outcomes.length - 1) return outcomes;
      const next = [...outcomes];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }

  private setOutcomes(edit: (outcomes: DraftOutcome[]) => DraftOutcome[]): void {
    this.bench.change((draft) => ({ ...draft, outcomes: edit(draft.outcomes) }));
  }
}

/**
 * The outcome table: checked from the top, the first row that holds wins, and
 * the last catches the rest.
 */
@Component({
  selector: 'qt-outcomes-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, OutcomeRow, ToolFieldIntervention],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="qt-card-title text-sm flex items-center gap-2">
            The outcome table
            <qt-tool-field-intervention field="outcome" label="Show the winning outcome in the hold dialog" />
          </h2>
          @if (bench.draft().intervention.enabled) {
            <div class="flex items-center gap-4 text-xs qt-text-secondary">
              <span class="flex items-center gap-1">
                Message
                <qt-tool-field-intervention field="message" label="Show the rendered message in the hold dialog" />
              </span>
              <span class="flex items-center gap-1">
                State
                <qt-tool-field-intervention field="state" label="Show the outcome state in the hold dialog" />
              </span>
            </div>
          }
          <p class="qt-hint">Checked top to bottom — the first row that holds wins. Tests on one line must all hold; any line of a row will do.</p>
        </div>
        <button
          type="button"
          class="qt-button qt-button-secondary qt-button-sm"
          [disabled]="full()"
          [attr.title]="full() ? 'At most ' + most + ' outcomes' : 'Insert a row above the catch-all'"
          (click)="add()"
        ><qt-icon name="plus" class="w-3.5 h-3.5" /> Add outcome ({{ outcomes().length }}/{{ most }})</button>
      </div>

      @for (outcome of outcomes(); track outcome.id) {
        <qt-outcome-row [outcome]="outcome" [index]="$index" [count]="outcomes().length" />
      }
    </section>
  `,
})
export class OutcomesSection {
  protected readonly bench = inject(WorkbenchDraft);
  protected readonly most = MAX_OUTCOMES;
  protected readonly outcomes = computed(() => this.bench.draft().outcomes);
  protected readonly full = computed(() => this.outcomes().length >= MAX_OUTCOMES);

  protected add(): void {
    const fresh: DraftOutcome = { id: nextDraftId('new-outcome'), catchAll: false, conditions: [], state: 'success', message: '', brief: '' };
    this.bench.change((draft) => ({ ...draft, outcomes: [...draft.outcomes.slice(0, -1), fresh, draft.outcomes[draft.outcomes.length - 1]] }));
  }
}
