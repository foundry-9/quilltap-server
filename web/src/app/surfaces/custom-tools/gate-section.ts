import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { CONTAINMENT_KEYS, ORDERING_KEYS, type ComparatorKey } from '@/lib/pascal/custom-tool.types';
import { INVENTORY_STATE_VALUES } from '@/lib/pascal/inventory-subjects';
import { issuesAt, reseatOperandForComparator, type DraftGateCondition, type GateMode } from '@/lib/pascal/tool-draft';
import { COMPARATOR_LABELS } from '@/lib/ui/custom-tools/comparator-labels';
import {
  GATE_MODE_OPTIONS,
  describeGateSlot,
  gateComparatorsFor,
  isGateKeyEdit,
  newGateCondition,
  progressKeyTitle,
  sameGateSlot,
  withGateSubject,
} from '@/lib/ui/custom-tools/conditions';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { Icon } from '../../ui/icon';
import { SegmentedRadioGroup } from '../../ui/segmented-radio-group';
import { takenChoice } from '../../ui/taken-choice';
import { AggregateKeyField, FailSoftHint, SubjectKeyField } from './chip-parts';
import { ChipList, ConditionGroups, type ChipEdit } from './condition-groups';
import { IssueLines } from './issue-lines';
import { LiteralOperandField } from './literal-operand-field';
import { WorkbenchDraft } from './workbench-draft';

const SUBJECTS: ReadonlyArray<{ value: DraftGateCondition['subject']; label: string }> = [
  { value: 'metadata', label: 'metadata' },
  { value: 'progress', label: 'progress' },
  { value: 'inventory', label: 'inventory state' },
  { value: 'inventoryCount', label: 'inventory count' },
  { value: 'inventoryAggregate', label: 'inventory aggregate' },
];

/** What a gate's key box says of itself, by what the key names. */
const KEY_BOX = {
  metadata: {
    label: 'Metadata key',
    placeholder: "key on the character's fact sheet",
    hint: "The invoking character's fact sheet — a key the character lacks never matches.",
  },
  progress: { label: 'Progress key', placeholder: 'cannon.complete', hint: progressKeyTitle('never matches') },
  inventory: {
    label: 'Inventory object reference',
    placeholder: 'Excalibur',
    hint: 'An object by id, title or name, written literally — a gate has no parameters to fill a placeholder. With no character or chat, the test never matches.',
  },
};

/** One test of the gate: what is read, how it is compared, and with what. */
@Component({
  selector: 'qt-gate-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AggregateKeyField, FailSoftHint, Icon, LiteralOperandField, SubjectKeyField],
  host: { class: 'contents' },
  template: `
    <div class="flex items-center gap-1 flex-wrap rounded border px-2 py-1" [class.qt-input-error]="hasError()">
      <select
        #subject
        class="qt-select qt-select-sm w-28 shrink-0"
        aria-label="Gate subject"
        title="Which sheet this test reads: the character's own metadata.json, their derived progressions, or what they carry."
        (change)="changeSubject(subject)"
      >
        @for (one of subjects; track one.value) {
          <option [value]="one.value" [selected]="one.value === condition().subject">{{ one.label }}</option>
        }
      </select>

      @if (condition().subject === 'inventoryAggregate') {
        <qt-aggregate-key-field [value]="condition().key" (changed)="setKey($event)" />
      } @else {
        <qt-subject-key-field [value]="condition().key" [placeholder]="box().placeholder" [label]="box().label" [hint]="box().hint" (changed)="setKey($event)" />
      }

      <!-- A select is as wide as its container, so its width is set, or it would push the operand onto a line of its own. -->
      <select #comparator class="qt-select qt-select-sm w-32 shrink-0" aria-label="Comparator" (change)="changeComparator(comparator)">
        @for (key of comparators(); track key) {
          <option [value]="key" [selected]="key === condition().comparator">{{ labels[key] }}</option>
        }
      </select>

      <qt-literal-operand-field
        [operand]="condition().operand"
        [showTypePicker]="!ordering() && !containment() && !ofObject()"
        pickerClass="w-24 shrink-0"
        textClass="w-32"
        [stateOptions]="condition().subject === 'inventory' ? states : null"
        (changed)="setOperand($event)"
      />

      @if ((ordering() || containment()) && !ofObject() && condition().subject !== 'inventoryAggregate') {
        <qt-fail-soft-hint
          [hint]="
            ordering()
              ? 'Matches only when the stored value is a number — anything else fails the test, fail-soft, never an error.'
              : 'Matches only when the stored value is text — anything else fails the test, fail-soft, never an error.'
          "
        />
      }

      <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Remove this condition" aria-label="Remove this condition" (click)="removed.emit()">
        <qt-icon name="close" class="w-3 h-3" />
      </button>
    </div>
  `,
})
export class GateChip {
  readonly condition = input.required<DraftGateCondition>();
  readonly hasError = input(false);
  readonly edited = output<ChipEdit<DraftGateCondition>>();
  readonly removed = output<void>();

  protected readonly subjects = SUBJECTS;
  protected readonly labels = COMPARATOR_LABELS;
  protected readonly states = INVENTORY_STATE_VALUES;
  protected readonly ordering = computed(() => ORDERING_KEYS.has(this.condition().comparator));
  protected readonly containment = computed(() => CONTAINMENT_KEYS.has(this.condition().comparator));
  protected readonly ofObject = computed(() => ['inventory', 'inventoryCount'].includes(this.condition().subject));
  protected readonly comparators = computed(() => gateComparatorsFor(this.condition().subject));
  protected readonly box = computed(() => {
    if (this.ofObject()) return KEY_BOX.inventory;
    return this.condition().subject === 'progress' ? KEY_BOX.progress : KEY_BOX.metadata;
  });

  protected changeSubject(select: HTMLSelectElement): void {
    const subject = takenChoice(select, this.condition().subject) as DraftGateCondition['subject'];
    this.edited.emit((chip) => withGateSubject(chip, subject));
  }

  protected changeComparator(select: HTMLSelectElement): void {
    const comparator = takenChoice(select, this.condition().comparator) as ComparatorKey;
    this.edited.emit((chip) => ({ ...chip, comparator, operand: reseatOperandForComparator(chip.operand, comparator) }));
  }

  protected setKey(key: string): void {
    this.edited.emit((chip) => ({ ...chip, key }));
  }

  protected setOperand(operand: DraftGateCondition['operand']): void {
    this.edited.emit((chip) => ({ ...chip, operand }));
  }
}

/**
 * Who may reach for the tool at all, tested before there is a roll: anyone,
 * only those whose sheet passes, or all but those. The port of `GateSection`.
 */
@Component({
  selector: 'qt-gate-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConditionGroups, GateChip, Icon, IssueLines, SegmentedRadioGroup],
  host: { class: 'block' },
  template: `
    <section class="qt-card p-4 space-y-3">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 class="qt-card-title text-sm">Who may reach for it</h2>
          <p class="qt-hint">
            Tested before the deal, against the invoking character’s <code>metadata.json</code>, their timed progressions, or what they carry in this chat — the only things known before a roll exists.
          </p>
        </div>
        <qt-segmented-radio-group
          class="flex rounded overflow-hidden border qt-border-default"
          ariaLabel="Availability"
          [options]="modes"
          [value]="mode()"
          [optionClass]="optionClass"
          (selected)="setMode($event)"
        />
      </div>

      @if (mode() === 'none') {
        <p class="text-xs qt-text-secondary">
          Every character in the scene is offered this tool. Set a condition and it becomes theirs alone — the model is never told a withheld tool exists, and the composer popup does not list it.
        </p>
      } @else {
        <div class="space-y-1">
          <p class="text-xs qt-text-secondary">
            {{ mode() === 'available' ? 'Offered only to a character whose sheet passes the tests below:' : 'Withheld from a character whose sheet passes the tests below:' }}
          </p>

          <qt-condition-groups [conditions]="bench.draft().gateConditions" (joined)="chips.join($event)">
            <ng-template #chip let-condition>
              <qt-gate-chip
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
          @if (sectionErrors().length > 0) {
            <qt-issue-lines class="space-y-1" [errors]="sectionErrors()" />
          }

          <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="add()"><qt-icon name="plus" class="w-3 h-3" /> add condition</button>

          <p class="qt-hint">Tests on one line must all hold; any line that holds opens the door.</p>
          <p class="qt-hint">
            A key the character lacks never matches. So an “only show if” withholds the tool from a character with no sheet at all, while a “do not show if” still offers it to them.
          </p>
        </div>
      }
    </section>
  `,
})
export class GateSection {
  protected readonly bench = inject(WorkbenchDraft);

  protected readonly optionClass = segmentedButtonClass('sm');
  protected readonly modes = GATE_MODE_OPTIONS.map(({ mode, label, title }) => ({ value: mode, label, title }));
  protected readonly mode = computed(() => this.bench.draft().gateMode);

  protected readonly chips = new ChipList<DraftGateCondition>({
    read: () => this.bench.draft().gateConditions,
    write: (gateConditions) => this.bench.patch({ gateConditions }),
    sameSlot: sameGateSlot,
    describe: describeGateSlot,
    isKeyEdit: isGateKeyEdit,
  });

  private readonly faults = computed(() =>
    issuesAt(this.bench.issues(), 'error', (where) => where.section === 'gate').map((issue) => ({
      message: issue.message,
      conditionId: issue.where.section === 'gate' ? issue.where.conditionId : undefined,
    })),
  );
  protected readonly sectionErrors = computed(() =>
    this.faults().filter((fault) => fault.conditionId === undefined).map((fault) => fault.message),
  );
  protected readonly faulty = computed(() => new Set(this.faults().map((fault) => fault.conditionId)));

  /** The tests stay when the mode changes: turning "only if" into "not if" is the commonest edit there is. */
  protected setMode(gateMode: GateMode): void {
    this.chips.notice.set(null);
    this.bench.patch({ gateMode });
  }

  protected add(): void {
    this.chips.add(newGateCondition());
  }
}
