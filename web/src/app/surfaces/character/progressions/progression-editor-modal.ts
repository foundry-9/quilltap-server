import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';

import {
  INCREMENTS,
  PERIOD_UNITS,
  PLACEHOLDER_LEGEND,
  endOnlyPlaceholdersIn,
  idFromName,
  initialForm,
  misbracketedPlaceholder,
  toLocalInput,
  toProgression,
  type CadenceMode,
  type ProgressionForm,
} from '@/lib/progressions/editor-form';
import { UNIT_MS, deriveProgression, renderProgressionReport, renderPublicProgressionLine } from '@/lib/progressions/engine';
import {
  MAX_PROGRESSION_DESCRIPTION_LENGTH,
  MAX_PROGRESSION_NAME_LENGTH,
  MAX_REPORT_TEMPLATE_LENGTH,
  PROGRESSION_ID_PATTERN,
  type TimeIncrement,
} from '@/lib/progressions/schema';

import { jsonEqual } from '../../../data/draft';
import { Icon } from '../../../ui/icon';
import { Modal, ModalTitle } from '../../../ui/modal';
import { everySecond } from './every-second';
import type { ProgressionEntry } from './progressions-data';

/** "Ends so long after it begins", the shortcuts nobody wants to work out by hand. */
const DURATIONS: ReadonlyArray<{ count: number; unit: TimeIncrement }> = [
  { count: 10, unit: 'minute' },
  { count: 1, unit: 'hour' },
  { count: 1, unit: 'day' },
  { count: 1, unit: 'week' },
  { count: 9, unit: 'month' },
];

/**
 * The progression editor, one dialog for one entry. The times are in the
 * browser's own zone and become instants on save; the wording has a live
 * preview by the engine the server prompts with.
 *
 * On create the id follows the name until the author edits it; afterwards it
 * never moves, since a custom tool addresses it. The form is seeded once: the
 * section makes a new editor for each entry.
 */
@Component({
  selector: 'qt-progression-editor-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    @let form = this.form();
    <qt-modal
      #modal
      [headerless]="true"
      [busy]="saving()"
      [dirty]="dirty()"
      maxWidth="2xl"
      dialogClass="w-full"
      bodyClass="flex-1 overflow-y-auto p-6 space-y-4"
      (closed)="closed.emit()"
    >
      <div class="flex items-start justify-between">
        <qt-modal-title titleClass="qt-heading-4">{{ heading() }}</qt-modal-title>
        <button type="button" class="qt-button-icon qt-button-ghost" aria-label="Close" [disabled]="saving()" (click)="modal.requestClose()">
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="space-y-1">
          <span class="qt-text-small">Name</span>
          <input #name type="text" class="qt-input w-full" placeholder="Cannon recharge" [maxLength]="limits.name" [value]="form.name" (input)="set({ name: name.value })" />
        </label>

        <label class="space-y-1">
          <span class="qt-text-small">Identifier <span class="qt-text-secondary">{{ isCreate() ? '(how a tool addresses it)' : '(fixed — tools address it)' }}</span></span>
          <input
            #identifier
            type="text"
            class="qt-input w-full font-mono"
            placeholder="cannon"
            [value]="effectiveId()"
            [disabled]="!isCreate()"
            (input)="setId(identifier.value)"
          />
        </label>
      </div>

      <label class="space-y-1 block">
        <span class="qt-text-small">Description <span class="qt-text-secondary">— one sentence, in the second person</span></span>
        <textarea
          #description
          class="qt-textarea w-full"
          rows="2"
          placeholder="You are carrying a child."
          [maxLength]="limits.description"
          [value]="form.description"
          (input)="set({ description: description.value })"
        ></textarea>
      </label>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="space-y-1">
          <span class="qt-text-small">Begins</span>
          <input #start type="datetime-local" class="qt-input w-full" [value]="form.start" (input)="set({ start: start.value })" />
        </label>
        <div class="space-y-1">
          @if (form.openEnded) {
            <span class="qt-text-small block">Ends</span>
          } @else {
            <label class="space-y-1 block">
              <span class="qt-text-small">Ends</span>
              <input #end type="datetime-local" class="qt-input w-full" [value]="form.end" (input)="set({ end: end.value })" />
            </label>
          }
          <label class="flex items-center gap-2 qt-text-small">
            <input #openEnded type="checkbox" [checked]="form.openEnded" (change)="set({ openEnded: openEnded.checked })" />
            No end: count up from the start
          </label>
        </div>
      </div>

      @if (form.openEnded) {
        <p class="qt-hint">It never finishes; it only tells how long it has been since it began, such as a child’s age.</p>
      } @else {
        <div class="flex items-center gap-2 flex-wrap">
          <span class="qt-text-small qt-text-secondary">Or ends</span>
          @for (one of durations; track one.unit) {
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="endAfter(one.count, one.unit)">+{{ one.count }} {{ one.unit }}{{ one.count === 1 ? '' : 's' }}</button>
          }
          <span class="qt-text-small qt-text-secondary">after it begins.</span>
        </div>
      }

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="space-y-1">
          <span class="qt-text-small">Spoken in <span class="qt-text-secondary">— the unit the report uses</span></span>
          <select #increment class="qt-select w-full" (change)="set({ increment: $any(increment.value) })">
            @for (unit of increments; track unit) {
              <option [value]="unit" [selected]="unit === form.increment">{{ unit }}s</option>
            }
          </select>
        </label>

        @if (!form.openEnded) {
          <label class="space-y-1">
            <span class="qt-text-small">Once it finishes</span>
            <select #onComplete class="qt-select w-full" (change)="set({ onComplete: $any(onComplete.value) })">
              <option value="keep" [selected]="form.onComplete === 'keep'">keep reporting it</option>
              <option value="once" [selected]="form.onComplete === 'once'">say so once, then go quiet</option>
            </select>
          </label>
        }
      </div>

      <fieldset class="space-y-2">
        <legend class="qt-text-small">Mentioned</legend>
        @for (one of cadences(); track one.mode) {
          <label class="flex items-center gap-2 qt-text-small">
            <input type="radio" name="cadence" [checked]="form.cadenceMode === one.mode" (change)="set({ cadenceMode: one.mode })" />
            {{ one.label }}
            @if (one.mode === 'period') {
              <span class="flex items-center gap-1">
                <input
                  #count
                  type="number"
                  min="1"
                  max="99999"
                  class="qt-input qt-input-sm w-20"
                  aria-label="Cadence count"
                  [value]="form.periodCount"
                  [disabled]="form.cadenceMode !== 'period'"
                  (input)="set({ periodCount: count.value })"
                />
                <select
                  #unit
                  class="qt-select qt-select-sm w-28"
                  aria-label="Cadence unit"
                  [disabled]="form.cadenceMode !== 'period'"
                  (change)="set({ periodUnit: unit.value })"
                >
                  @for (choice of periodUnits; track choice.value) {
                    <option [value]="choice.value" [selected]="choice.value === form.periodUnit">{{ choice.label }}</option>
                  }
                </select>
              </span>
            }
          </label>
        }
        <p class="qt-hint">
          A change you make here, or one a tool makes, is always announced on the very next turn — the cadence only governs the quiet stretches in between.
        </p>
      </fieldset>

      @if (!form.openEnded) {
        <label class="flex items-center gap-2 qt-text-small">
          <input #percentage type="checkbox" [checked]="form.percentageReport" (change)="set({ percentageReport: percentage.checked })" />
          Include the percentage in the default wording
        </label>
      }

      <div class="space-y-1">
        <label class="flex items-center gap-2 qt-text-small">
          <input #isPublic type="checkbox" [checked]="form.isPublic" (change)="set({ isPublic: isPublic.checked })" />
          Public — others may know of it
        </label>
        <p class="qt-hint">
          A public progression is part of what others are told about the character — the Host’s introduction and the identity a tool looks up — in plain third-person wording, never your description or template. A private one is still reported to the character themselves.
        </p>
      </div>

      @if (!form.openEnded) {
        <div class="space-y-2">
          <label class="flex items-center gap-2 qt-text-small">
            <input #hasQuantity type="checkbox" [checked]="form.hasQuantity" (change)="set({ hasQuantity: hasQuantity.checked })" />
            It fills a measurable amount (megajoules, litres, rounds)
          </label>
          @if (form.hasQuantity) {
            <div class="grid grid-cols-3 gap-2">
              <label class="space-y-1">
                <span class="qt-text-small">Full amount</span>
                <input #total type="number" step="any" class="qt-input w-full" [value]="form.quantityTotal" (input)="set({ quantityTotal: total.value })" />
              </label>
              <label class="space-y-1">
                <span class="qt-text-small">Unit</span>
                <input #measure type="text" maxlength="16" class="qt-input w-full" placeholder="MJ" [value]="form.quantityUnit" (input)="set({ quantityUnit: measure.value })" />
              </label>
              <label class="space-y-1">
                <span class="qt-text-small">Decimals</span>
                <input #decimals type="number" min="0" max="6" class="qt-input w-full" [value]="form.quantityPrecision" (input)="set({ quantityPrecision: decimals.value })" />
              </label>
            </div>
          }
        </div>
      }

      <div class="space-y-2">
        <label class="space-y-1 block">
          <span class="qt-text-small">How it’s told <span class="qt-text-secondary">— leave blank for the default wording</span></span>
          <textarea
            #wording
            class="qt-textarea w-full"
            rows="2"
            [placeholder]="wordingPlaceholder"
            [maxLength]="limits.wording"
            [value]="form.reportTemplate"
            (input)="set({ reportTemplate: wording.value })"
          ></textarea>
        </label>
        @if (emptyWhenOpen(); as blanks) {
          <p class="qt-text-small qt-text-destructive">With no end, {{ blanks.names }} {{ blanks.verb }} nothing to say and will be left blank.</p>
        }
        @if (misbracketed(); as placeholder) {
          <p class="qt-text-small qt-text-destructive">Placeholders take two curly braces: write {{ placeholder }}, or it is shown exactly as typed.</p>
        }
        <details class="qt-text-small">
          <summary class="cursor-pointer qt-text-secondary">What you may write in it</summary>
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 mt-2">
            @for (one of legend; track one[0]) {
              <div class="contents">
                <dt class="font-mono text-xs qt-text">{{ one[0] }}</dt>
                <dd class="text-xs qt-text-secondary">{{ one[1] }}</dd>
              </div>
            }
          </dl>
          <p class="qt-hint mt-2">
            This wording covers the stretch while it is running. Before it starts and after it finishes the report says so in its own words, which no template overrides.
          </p>
        </details>
      </div>

      @if (preview(); as lines) {
        <div class="qt-card p-3 space-y-2">
          <div>
            <p class="qt-text-small qt-text-secondary mb-1">As {{ characterName() || 'the character' }} would read it now:</p>
            <p class="qt-text-small italic">{{ lines.own }}</p>
          </div>
          <div>
            <p class="qt-text-small qt-text-secondary mb-1">As others are told it:</p>
            <p class="qt-text-small italic">{{ lines.public ?? (form.isPublic ? 'Nothing — it has finished and gone quiet.' : 'Nothing — it is private.') }}</p>
          </div>
        </div>
      }

      @if (error(); as message) {
        <p class="qt-text-small qt-text-destructive">{{ message }}</p>
      }

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button-primary" [disabled]="saving()" (click)="save()">
          {{ saving() ? 'Saving…' : isCreate() ? 'Add progression' : 'Save changes' }}
        </button>
      </div>
    </qt-modal>
  `,
})
export class ProgressionEditorModal implements OnInit {
  /** The entry being edited; null for a new one. */
  readonly editing = input.required<ProgressionEntry | null>();
  /** Ids in use, so a new entry cannot silently take the place of one. */
  readonly existingIds = input.required<readonly string[]>();
  /** Whose progression it is, for the preview. */
  readonly characterName = input<string>();
  readonly saving = input(false);
  readonly closed = output<void>();
  readonly saved = output<ProgressionEntry>();

  protected readonly limits = {
    name: MAX_PROGRESSION_NAME_LENGTH,
    description: MAX_PROGRESSION_DESCRIPTION_LENGTH,
    wording: MAX_REPORT_TEMPLATE_LENGTH,
  };
  protected readonly durations = DURATIONS;
  protected readonly increments = INCREMENTS;
  protected readonly periodUnits = PERIOD_UNITS;
  protected readonly legend = PLACEHOLDER_LEGEND;
  protected readonly wordingPlaceholder =
    'Empty — the default wording is used (see the preview below). For example: {{description}} You are {{elapsedWhole}} along.';

  protected readonly form = signal<ProgressionForm>(initialForm(null));
  private readonly opening = signal<ProgressionForm>(this.form());
  protected readonly dirty = computed(() => !jsonEqual(this.form(), this.opening()));
  private readonly idTouched = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly now = everySecond();

  protected readonly isCreate = computed(() => this.editing() === null);
  protected readonly effectiveId = computed(() =>
    this.isCreate() && !this.idTouched() ? idFromName(this.form().name) : this.form().id,
  );
  protected readonly heading = computed(() =>
    this.isCreate() ? 'New progression' : `Edit “${this.form().name || this.effectiveId()}”`,
  );
  protected readonly cadences = computed<Array<{ mode: CadenceMode; label: string }>>(() => [
    { mode: 'turn', label: 'every turn' },
    { mode: 'increment', label: `whenever the ${this.form().increment} count changes` },
    { mode: 'period', label: 'at most once every' },
  ]);
  /** The placeholder to write in place of a misbracketed one, or null. */
  protected readonly misbracketed = computed(() => {
    const name = misbracketedPlaceholder(this.form().reportTemplate);
    return name ? `{{${name}}}` : null;
  });
  protected readonly emptyWhenOpen = computed(() => {
    const { openEnded, reportTemplate } = this.form();
    const names = openEnded ? endOnlyPlaceholdersIn(reportTemplate) : [];
    if (names.length === 0) return null;
    return { names: names.map((name) => `{{${name}}}`).join(', '), verb: names.length === 1 ? 'has' : 'have' };
  });
  /** What the character reads now, and what others are told (null when private or gone quiet). */
  protected readonly preview = computed(() => {
    const built = toProgression(this.form());
    if (!built.ok) return null;
    const derived = deriveProgression(this.effectiveId() || 'preview', built.value, this.now());
    return { own: renderProgressionReport(built.value, derived), public: renderPublicProgressionLine(built.value, derived) };
  });

  ngOnInit(): void {
    this.opening.set(initialForm(this.editing()));
    this.form.set(this.opening());
  }

  protected set(patch: Partial<ProgressionForm>): void {
    this.form.update((form) => ({ ...form, ...patch }));
  }

  protected setId(id: string): void {
    this.idTouched.set(true);
    this.set({ id });
  }

  protected endAfter(count: number, unit: TimeIncrement): void {
    const start = Date.parse(this.form().start);
    if (!Number.isNaN(start)) this.set({ end: toLocalInput(new Date(start + count * UNIT_MS[unit]).toISOString()) });
  }

  protected save(): void {
    const id = this.effectiveId().trim();
    if (!PROGRESSION_ID_PATTERN.test(id)) {
      this.error.set('The id must be lowercase, start with a letter, and hold only letters, digits, _ and -.');
      return;
    }
    if (this.isCreate() && this.existingIds().includes(id)) {
      this.error.set(`This character already carries a progression called “${id}”.`);
      return;
    }
    const built = toProgression(this.form());
    if (!built.ok) {
      this.error.set(built.reason);
      return;
    }
    this.error.set(null);
    this.saved.emit({ id, progression: built.value });
  }
}
