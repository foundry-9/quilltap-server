import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { CONTAINMENT_KEYS, ORDERING_KEYS, type ComparatorKey } from '@/lib/pascal/custom-tool.types';
import { INVENTORY_STATE_VALUES } from '@/lib/pascal/inventory-subjects';
import {
  reseatOperandForComparator,
  type ConditionOperand,
  type DraftCondition,
  type LiteralOperand,
} from '@/lib/pascal/tool-draft';
import { COMPARATOR_LABELS } from '@/lib/ui/custom-tools/comparator-labels';
import {
  blankLiteral,
  conditionComparators,
  eligibleOperandParams,
  progressKeyTitle,
  subjectSelectValue,
  subjectTypeUnknowable,
  typeOfSubject,
  withConditionSubject,
} from '@/lib/ui/custom-tools/conditions';

import { Icon } from '../../ui/icon';
import { takenChoice } from '../../ui/taken-choice';
import { AggregateKeyField, FailSoftHint, ParamRefSelect, RawRefBadge, SubjectKeyField } from './chip-parts';
import type { ChipEdit } from './condition-groups';
import { LiteralOperandField } from './literal-operand-field';
import { WorkbenchDraft } from './workbench-draft';

interface SubjectChoice {
  value: string;
  label: string;
  title?: string;
}

const FIXED_SUBJECTS: readonly SubjectChoice[] = [
  { value: 'metadata', label: 'Metadata…' },
  { value: 'progress', label: 'Progress…', title: "A derived field of one of the character's timed progressions" },
  { value: 'inventory', label: 'Inventory state…', title: "An object's state for the rolling character: equipped, carried, reachable or absent" },
  { value: 'inventoryCount', label: 'Inventory count…', title: "How many of an object's kind the rolling character has equipped" },
  { value: 'inventoryAggregate', label: 'Inventory aggregate…', title: 'One attribute across everything equipped, owned or reachable' },
];

const CONSULT_SUBJECTS: readonly SubjectChoice[] = [
  { value: 'llm', label: 'Consult answer', title: 'What the consulted model answered' },
  { value: 'llm-ok', label: 'Consult succeeded', title: 'Whether the consult produced an answer at all' },
];

const OBJECT_BOX = {
  label: 'Inventory object reference',
  placeholder: 'Excalibur, or {{params.weapon}}',
  hint: 'The object, by id, title or name — a template, so {{params.weapon}} lets a parameter choose. A run nobody made declines the test.',
};

/** What a chip's key box says of itself, by what the key names. */
const KEY_BOXES: Partial<Record<string, { label: string; placeholder: string; hint: string }>> = {
  metadata: {
    label: 'Metadata key',
    placeholder: "key on the character's fact sheet",
    hint: "The invoking character's fact sheet — a key the character lacks simply doesn't match.",
  },
  progress: { label: 'Progress key', placeholder: 'cannon.complete', hint: progressKeyTitle('simply doesn’t match') },
  inventory: OBJECT_BOX,
  inventoryCount: OBJECT_BOX,
};

/** One test of an outcome row: a subject, a comparator and an operand. The port of `ConditionChip` in `OutcomesSection`. */
@Component({
  selector: 'qt-condition-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AggregateKeyField, FailSoftHint, Icon, LiteralOperandField, ParamRefSelect, RawRefBadge, SubjectKeyField],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-1 flex-wrap rounded border px-2 py-1" [class.qt-input-error]="hasError()">
      <select #subject class="qt-select qt-select-sm" aria-label="Condition subject" (change)="changeSubject(subject)">
        @for (one of subjects(); track one.value) {
          <option [value]="one.value" [selected]="one.value === subjectValue()" [attr.title]="one.title">{{ one.label }}</option>
        }
      </select>

      @if (keyBox(); as box) {
        <qt-subject-key-field [value]="key()" [placeholder]="box.placeholder" [label]="box.label" [hint]="box.hint" (changed)="setKey($event)" />
      } @else if (condition().subject.kind === 'inventoryAggregate') {
        <qt-aggregate-key-field [value]="key()" (changed)="setKey($event)" />
      }

      <select #comparator class="qt-select qt-select-sm min-w-14" aria-label="Comparator" (change)="changeComparator(comparator)">
        @for (key of comparators(); track key) {
          <option [value]="key" [selected]="key === condition().comparator">{{ labels[key] }}</option>
        }
      </select>

      <div class="flex items-center gap-1">
        @if (condition().operand; as operand) {
          @if (operand.kind === 'state') {
            <qt-raw-ref-badge hint="This operand draws from persistent state. Edit $state references in the raw JSON.">$state: {{ operand.path }} → {{ operand.fallback }}</qt-raw-ref-badge>
          } @else if (operand.kind === 'inventory') {
            <qt-raw-ref-badge hint="This operand draws from an object the rolling character carries. Edit $inventory references in the raw JSON.">$inventory: {{ operand.path }} → {{ operand.fallback }}</qt-raw-ref-badge>
          } @else if (operand.kind === 'param') {
            <qt-param-ref-select [value]="operand.name" [names]="eligible()" label="Operand parameter" (changed)="setOperand({ kind: 'param', name: $event })" />
          } @else {
            <qt-literal-operand-field
              [operand]="shownLiteral(operand)"
              [showTypePicker]="unknowable() && !ordering() && !containment()"
              [stateOptions]="condition().subject.kind === 'inventory' ? states : null"
              (changed)="setOperand($event)"
            />
          }
        }
        <button
          type="button"
          class="qt-button qt-button-ghost qt-button-sm"
          [disabled]="!named() && eligible().length === 0"
          [attr.title]="named() ? 'Use a literal instead' : eligible().length === 0 ? 'Declare a compatible parameter first' : 'Compare against a parameter'"
          aria-label="Toggle operand between a literal and a parameter reference"
          (click)="swapOperand()"
        ><qt-icon name="swap" class="w-3 h-3" /></button>
      </div>

      @if (softHint(); as hint) {
        <qt-fail-soft-hint [hint]="hint" />
      }

      <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Remove this condition" aria-label="Remove this condition" (click)="removed.emit()">
        <qt-icon name="close" class="w-3 h-3" />
      </button>
    </div>
  `,
})
export class ConditionChip {
  readonly condition = input.required<DraftCondition>();
  readonly hasError = input(false);
  readonly edited = output<ChipEdit<DraftCondition>>();
  readonly removed = output<void>();

  private readonly bench = inject(WorkbenchDraft);
  protected readonly labels = COMPARATOR_LABELS;
  protected readonly states = INVENTORY_STATE_VALUES;

  private readonly parameters = computed(() => this.bench.draft().parameters);
  private readonly subjectType = computed(() => typeOfSubject(this.condition().subject, this.parameters()));
  protected readonly unknowable = computed(() => subjectTypeUnknowable(this.condition().subject, this.subjectType()));
  protected readonly comparators = computed(() => conditionComparators(this.condition().subject, this.subjectType()));
  protected readonly eligible = computed(() => eligibleOperandParams(this.condition(), this.parameters()));
  protected readonly ordering = computed(() => ORDERING_KEYS.has(this.condition().comparator));
  protected readonly containment = computed(() => CONTAINMENT_KEYS.has(this.condition().comparator));
  protected readonly named = computed(() => this.condition().operand.kind === 'param');

  protected readonly subjectValue = computed(() => subjectSelectValue(this.condition().subject));
  protected readonly subjects = computed<SubjectChoice[]>(() => {
    const named = this.parameters().filter((p) => p.name).map((p) => ({ value: `param:${p.name}`, label: `Parameter: ${p.name}` }));
    const choices = [
      { value: 'value', label: 'Value' },
      { value: 'roll', label: 'Raw roll', title: 'The raw pre-transform draw' },
      ...new Map(named.map((choice) => [choice.value, choice])).values(),
      ...FIXED_SUBJECTS,
      ...(this.bench.draft().llmEnabled ? CONSULT_SUBJECTS : []),
    ];
    // A subject no longer on offer is said, not passed off as the first that is.
    const { subject } = this.condition();
    if (choices.some((choice) => choice.value === this.subjectValue())) return choices;
    const gone =
      subject.kind === 'param'
        ? { value: this.subjectValue(), label: `Parameter: ${subject.name || '—'}` }
        : CONSULT_SUBJECTS.find((choice) => choice.value === subject.kind);
    return gone ? [...choices, gone] : choices;
  });
  protected readonly key = computed(() => {
    const { subject } = this.condition();
    return 'key' in subject ? subject.key : '';
  });
  protected readonly keyBox = computed(() => KEY_BOXES[this.condition().subject.kind]);

  protected readonly softHint = computed(() => {
    const { kind } = this.condition().subject;
    if (kind === 'metadata' || kind === 'progress') {
      if (this.ordering()) return 'Matches only when the stored value is a number — anything else declines the row at run time, fail-soft, never an error.';
      if (this.containment()) return 'Matches only when the stored value is text — anything else declines the row at run time, fail-soft, never an error.';
    }
    if (kind === 'llm') {
      if (this.ordering()) return 'Matches only when the answer reads as a number — anything else declines the row at run time, fail-soft, never an error.';
      if (this.containment()) return "Searches the answer without regard to case — 'west door' finds 'the West Door'.";
    }
    return null;
  });

  /** Text against a numeric subject shows as a blank number: typing in it makes the operand one. */
  protected shownLiteral(operand: LiteralOperand): LiteralOperand {
    return operand.kind === 'string' && !this.containment() && this.subjectType() === 'number' ? { kind: 'number', text: '' } : operand;
  }

  protected changeSubject(select: HTMLSelectElement): void {
    const value = takenChoice(select, this.subjectValue());
    this.edited.emit((chip) => withConditionSubject(chip, value, this.parameters()));
  }

  protected changeComparator(select: HTMLSelectElement): void {
    const comparator = takenChoice(select, this.condition().comparator) as ComparatorKey;
    this.edited.emit((chip) => ({ ...chip, comparator, operand: reseatOperandForComparator(chip.operand, comparator) }));
  }

  protected setKey(key: string): void {
    this.edited.emit((chip) => ('key' in chip.subject ? { ...chip, subject: { ...chip.subject, key } } : chip));
  }

  protected setOperand(operand: ConditionOperand): void {
    this.edited.emit((chip) => ({ ...chip, operand }));
  }

  protected swapOperand(): void {
    this.setOperand(
      this.named()
        ? blankLiteral(this.condition().comparator, this.subjectType())
        : { kind: 'param', name: this.eligible()[0] ?? '' },
    );
  }
}
