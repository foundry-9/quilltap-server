import { ChangeDetectionStrategy, Component, computed, effect, inject, output, signal, untracked } from '@angular/core';

import { WORKBENCH_AGENT_RUN_SCOPE } from '@/lib/agent-runs/types';
import { mockInventoryContext } from '@/lib/pascal/bench-inventory';
import type { CustomToolAuditResult } from '@/lib/pascal/run-result.types';
import { formatValue } from '@/lib/pascal/expressions';
import { definitionFromDraft, reachableOutcomesMissingBrief, type ToolDraft } from '@/lib/pascal/tool-draft';
import { evaluateToolGate } from '@/lib/pascal/tool-gate';
import { flattenProgressions } from '@/lib/progressions/engine';
import { apiFetch } from '@/lib/query/fetcher';
import {
  auditOracleInput,
  benchGateOf,
  benchParameterSpecs,
  draftReadsState,
  draftTestsInventory,
  draftTestsMetadata,
  mockInventoryProblem,
  mockRowsOf,
  parseJsonObject,
  previewOracleInput,
  stateToken,
  type BenchOracle,
  type BenchRoll,
  type MockInventoryDraftRow,
} from '@/lib/ui/custom-tools/bench';
import { coerceParamValues, initialParamValues, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { CustomToolParamsForm } from '../../ui/custom-tool-params-form';
import { Icon } from '../../ui/icon';
import { SegmentedRadioGroup, type SegmentedOption } from '../../ui/segmented-radio-group';
import { takenChoice } from '../../ui/taken-choice';
import { AgentRunLog } from '../salon-tools/agent-run-log';
import { BenchRollBubble, GateVerdict } from './bench-roll';
import { MockInventory } from './mock-inventory';
import { WorkbenchDraft } from './workbench-draft';
import { workbenchError } from './workbench-words';

type SheetMode = 'character' | 'manual';

const SHEET_MODES: SegmentedOption<SheetMode>[] = [
  { value: 'character', label: 'Pick a character' },
  { value: 'manual', label: 'Hand-typed sheet' },
];

const ORACLE_MODES: SegmentedOption<BenchOracle['mode']>[] = [
  { value: 'scripted', label: 'Scripted answer' },
  { value: 'fail', label: 'Silence', title: 'The consult fails; the run shows your error line' },
  { value: 'live', label: 'Ask it live', title: 'A single roll asks the real model — one paid consult per roll' },
];

/** The rolls kept on the bench. */
const ROLLS_KEPT = 10;

const isBlankSheet = (text: string): boolean => text.replace(/\s/g, '') === '{}';

/**
 * The Workbench's right-hand panel: a dry run, the sheet, state and inventory
 * it is dealt against, the audit of ten thousand, and the file as it would be
 * saved. Every roll is the server's (`?action=preview` and `?action=audit`),
 * dealt by the code a chat uses; the bench posts nothing and writes nothing.
 * The port of `ProvingBench`.
 */
@Component({
  selector: 'qt-proving-bench',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog, BenchRollBubble, CustomToolParamsForm, GateVerdict, Icon, MockInventory, SegmentedRadioGroup],
  host: { class: 'block space-y-3' },
  template: `
    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">The proving bench</h3>
      <!-- A gap, not space-y: the form's fields are this column's own. -->
      <div class="flex flex-col gap-2">
        <qt-custom-tool-params-form [parameters]="specs()" [values]="values()" idPrefix="bench" (changed)="setValue($event)" />
        <label class="flex items-center gap-2 text-sm">
          <input #hush type="checkbox" class="qt-checkbox" [checked]="isPrivate()" (change)="isPrivate.set(hush.checked)" />
          Roll privately
        </label>
        <button
          type="button"
          class="qt-button qt-button-primary qt-button-sm w-full"
          [disabled]="shut() || rolling()"
          [attr.title]="shut() ? 'The draft must be valid before the bench will deal' : null"
          (click)="deal()"
        ><qt-icon name="play" class="w-3.5 h-3.5" /> {{ rolling() ? 'Rolling…' : 'Roll' }}</button>
        <!-- A live consult that researches shows its lookups while the roll is out. -->
        @if (rolling() && dealtLive()) {
          <qt-agent-run-log [scope]="runScope" />
        }
        @if (rollError(); as message) {
          <p class="text-xs qt-text-destructive">{{ message }}</p>
        }
      </div>
      @for (roll of rolls(); track roll) {
        <qt-bench-roll [roll]="roll" [faded]="$index > 0" />
      }
    </section>

    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">The fact sheet</h3>
      <p class="qt-hint">
        Metadata tests read the invoking character’s <code>metadata.json</code>, and <code>progress</code> tests read the <code>progressions</code> key inside it. Lend the bench a sheet, or it rolls as nobody in particular.
      </p>
      <qt-segmented-radio-group
        class="flex rounded overflow-hidden border qt-border-default w-fit"
        ariaLabel="Fact sheet mode"
        [options]="sheetModes"
        [value]="sheetMode()"
        [optionClass]="optionClass"
        (selected)="sheetMode.set($event)"
      />

      @if (sheetMode() === 'character') {
        <select #chair class="qt-select qt-select-sm w-full" aria-label="Character whose fact sheet to use" (change)="seat(chair)">
          <option value="" [selected]="chairId() === ''">— nobody in particular —</option>
          @for (character of characters(); track character.characterId) {
            <option [value]="character.characterId" [selected]="character.characterId === chairId()">{{ character.characterName }}</option>
          }
        </select>
      } @else {
        <div>
          <textarea
            #sheet
            rows="3"
            class="qt-textarea w-full font-mono text-xs"
            [class.qt-input-error]="sheetError()"
            [value]="sheetText()"
            aria-label="Hand-typed fact sheet (JSON object)"
            spellcheck="false"
            (input)="sheetText.set(sheet.value)"
          ></textarea>
          @if (sheetError(); as message) {
            <p class="text-xs qt-text-destructive">{{ message }}</p>
          }
        </div>
      }

      @if (missesSheet()) {
        <p class="text-xs qt-text-secondary">No fact sheet supplied — metadata tests will all decline, exactly as for an unattributed manual roll.</p>
      }

      @if (progress(); as derived) {
        <div class="space-y-1">
          <p class="text-xs qt-text-secondary">
            Progressions derived from this sheet, as of now — what a <code>progress</code> test or <code>{{ progressRef }}</code> would read this second:
          </p>
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-xs">
            @for (one of progressRows(); track one.key) {
              <div class="contents">
                <dt class="qt-text-secondary">{{ one.key }}</dt>
                <dd class="qt-text truncate">{{ one.value }}</dd>
              </div>
            }
          </dl>
        </div>
      }

      @if (gate()) {
        <qt-gate-verdict [verdict]="verdict()" />
      }
    </section>

    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">Mock state</h3>
      <p class="qt-hint">
        The merged state (chat → project → group → general) a roll resolves <code>$state</code> references against. A path that is absent or the wrong type falls back to the reference’s own fallback.
      </p>
      <textarea
        #state
        rows="3"
        class="qt-textarea w-full font-mono text-xs"
        [class.qt-input-error]="stateError()"
        [value]="stateText()"
        aria-label="Mock merged state (JSON object)"
        spellcheck="false"
        (input)="stateText.set(state.value)"
      ></textarea>
      @if (stateError(); as message) {
        <p class="text-xs qt-text-destructive">{{ message }}</p>
      }
      @if (missesState()) {
        <p class="text-xs qt-text-secondary">No mock state supplied — every <code>$state</code> reference will use its fallback.</p>
      }
    </section>

    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">Mock inventory</h3>
      <p class="qt-hint">
        What the rolling character carries, as the bench pretends it: a reference, its state, and — optionally — how many of its kind are equipped and a <code>metadata</code> object for aggregate tests. A reference no row names reads as absent. The bench cannot tell whether an object exists, so its fields render as written and <code>$inventory</code> falls back.
      </p>
      <qt-mock-inventory [(rows)]="mockInventory" />
      @if (missesInventory()) {
        <p class="text-xs qt-text-secondary">No mock inventory — every inventory test declines, exactly as for a run nobody made.</p>
      }
    </section>

    @if (draft().llmEnabled) {
      <section class="qt-card p-3 space-y-2">
        <h3 class="qt-card-title text-sm">The oracle</h3>
        <p class="qt-hint">This tool consults a model mid-run. Script its answer here, or spend a real consult on a single roll.</p>
        <qt-segmented-radio-group
          class="flex rounded overflow-hidden border qt-border-default w-fit"
          ariaLabel="Oracle mode"
          [options]="oracleModes"
          [value]="oracleMode()"
          [optionClass]="optionClass"
          (selected)="oracleMode.set($event)"
        />
        @if (oracleMode() === 'scripted') {
          <div>
            <textarea
              #answer
              rows="2"
              class="qt-textarea w-full text-xs"
              [value]="oracleAnswer()"
              placeholder="What shall the oracle be made to say?"
              aria-label="Scripted oracle answer"
              (input)="oracleAnswer.set(answer.value)"
            ></textarea>
            @if (oracleAnswer().trim() === '') {
              <p class="text-xs qt-text-secondary">Empty — the bench treats this as silence, and the run shows your error line.</p>
            }
          </div>
        } @else if (oracleMode() === 'live') {
          <p class="text-xs qt-text-secondary">
            {{
              draft().llmResearch === 'none'
                ? 'Each roll pays for one real consult through the cheap-model machinery.'
                : 'Each roll pays for one real consult on the Brahma inline model, lookups and all, and may take some minutes about it.'
            }}
            The audit never goes live — it deals its hands against the scripted answer, or silence.
          </p>
          @if (draft().llmResearch !== 'none') {
            <p class="text-xs qt-text-secondary">
              This consult is researched, and a bench trial has no conversation for the researcher to read.
              @if (draft().llmResearch === 'chat') {
                On this chat’s stores it searches what the character in the chair may read — with nobody in the chair, it comes back empty-handed and the run shows your error line.
              }
            </p>
          }
        }
      </section>
    }

    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">The audit</h3>
      <button
        type="button"
        class="qt-button qt-button-secondary qt-button-sm w-full"
        [disabled]="shut() || auditing()"
        [attr.title]="shut() ? 'The draft must be valid before the house will audit it' : null"
        (click)="dealTenThousand()"
      >{{ auditing() ? 'Dealing…' : 'Deal ten thousand hands' }}</button>
      @if (auditError(); as message) {
        <p class="text-xs qt-text-destructive">{{ message }}</p>
      }
      @if (audit(); as report) {
        <div class="space-y-1">
          <p class="text-xs qt-text-secondary">{{ report.summary }}</p>
          @for (row of report.rows; track row.index) {
            <div class="space-y-0.5">
              <div class="flex justify-between text-xs">
                <span>{{ row.label }} <span class="qt-text-secondary">({{ row.state }})</span></span>
                <span>{{ row.share }}%</span>
              </div>
              <div class="qt-progress qt-progress-sm">
                <!-- The bar's colour is its family's own variable, so a theme that restyles qt-progress restyles these. -->
                <div class="qt-progress-fill" [style.width.%]="row.width" [style.--qt-progress-indicator]="row.colour"></div>
              </div>
              @if (row.missesBrief) {
                <p class="text-xs qt-text-destructive">
                  This outcome can win, and the consult prompt reads {{ briefRef }}, but the row has no brief — the model would be shown the placeholder as written. Give it a brief.
                </p>
              }
              @if (row.neverFired) {
                <p class="text-xs qt-text-secondary">
                  This outcome never fired in {{ report.runs }} draws <em>with these parameters and this fact sheet</em> — it may be unreachable, reachable only with other parameter values, or gated on metadata this sheet doesn’t carry.
                </p>
              }
            </div>
          }
        </div>
      }
    </section>

    <section class="qt-card p-3 space-y-2">
      <h3 class="qt-card-title text-sm">The exact bytes</h3>
      <p class="qt-hint">What Save would write — the form’s teaching surface.</p>
      <!-- What scrolls must be reachable without a mouse. -->
      <pre tabindex="0" class="text-xs font-mono qt-bg-muted rounded p-2 overflow-x-auto max-h-64 overflow-y-auto whitespace-pre">{{ bytes() }}</pre>
    </section>
  `,
})
export class ProvingBench {
  /** A roll landed on this outcome. */
  readonly matched = output<string | null>();

  private readonly bench = inject(WorkbenchDraft);
  protected readonly draft = this.bench.draft;

  protected readonly runScope = WORKBENCH_AGENT_RUN_SCOPE;
  protected readonly sheetModes = SHEET_MODES;
  protected readonly oracleModes = ORACLE_MODES;
  protected readonly optionClass = segmentedButtonClass('xs');
  protected readonly progressRef = '{{progress.…}}';
  protected readonly briefRef = '{{outcome.brief}}';

  /** What Save would write, which every roll and audit is dealt from. */
  private readonly definition = computed(() => definitionFromDraft(this.draft()));
  protected readonly bytes = computed(() => `${JSON.stringify(this.definition(), null, 2)}\n`);

  // -- The parameters ---------------------------------------------------------

  protected readonly specs = computed(() => benchParameterSpecs(this.definition()));
  private readonly touched = signal<ParameterFormValues>({});
  /** The declared defaults under what a person has set. */
  protected readonly values = computed(() => ({ ...initialParamValues(this.specs()), ...this.touched() }));
  protected readonly isPrivate = signal(false);

  protected setValue({ name, value }: { name: string; value: string | boolean }): void {
    this.touched.update((values) => ({ ...values, [name]: value }));
  }

  // -- The fact sheet ---------------------------------------------------------

  protected readonly characters = computed(() => this.bench.destinations()?.characters ?? []);
  /** The character in the chair: the one whose wardrobe is browsed. */
  protected readonly chairId = computed(() => {
    const vantage = this.bench.vantage();
    return vantage.kind === 'character' ? vantage.characterId : '';
  });
  protected readonly sheetMode = signal<SheetMode>('manual');
  protected readonly sheetText = signal('{}');
  private readonly typedSheet = computed(() => parseJsonObject(this.sheetText()));
  protected readonly sheetError = computed(() => {
    const sheet = this.typedSheet();
    if (this.sheetMode() !== 'manual' || sheet.ok) return null;
    return sheet.reason === 'invalid' ? 'The fact sheet is not valid JSON.' : 'The fact sheet must be a single JSON object.';
  });
  /** The sheet a roll is sent: a character's is read by the server, from their vault. */
  private readonly metadata = computed<Record<string, unknown> | undefined>(() => {
    if (this.sheetMode() === 'character') return this.chairId() ? { characterId: this.chairId() } : undefined;
    const sheet = this.typedSheet();
    return sheet.ok ? sheet.value : undefined;
  });
  protected readonly missesSheet = computed(
    () => draftTestsMetadata(this.draft()) && (this.sheetMode() === 'manual' ? isBlankSheet(this.sheetText()) : !this.chairId()),
  );

  /** The clock the derived progressions read. It runs only while a typed sheet holds some (#320). */
  private readonly now = signal(Date.now());
  private readonly hasProgressions = computed(() => {
    const sheet = this.typedSheet();
    return this.sheetMode() === 'manual' && sheet.ok && Object.hasOwn(sheet.value, 'progressions');
  });
  protected readonly progress = computed(() => {
    const sheet = this.typedSheet();
    if (!this.hasProgressions() || !sheet.ok) return null;
    const derived = flattenProgressions(sheet.value, this.now());
    return Object.keys(derived).length > 0 ? derived : null;
  });
  protected readonly progressRows = computed(() =>
    Object.entries(this.progress() ?? {}).map(([key, value]) => ({ key, value: String(value) })),
  );

  // -- State, inventory and oracle ----------------------------------------------

  protected readonly stateText = signal('{}');
  private readonly mockState = computed(() => parseJsonObject(this.stateText()));
  protected readonly stateError = computed(() => {
    const state = this.mockState();
    if (state.ok) return null;
    return state.reason === 'invalid' ? 'Mock state is not valid JSON.' : 'Mock state must be a single JSON object.';
  });
  protected readonly missesState = computed(() => isBlankSheet(this.stateText()) && draftReadsState(this.draft()));

  protected readonly mockInventory = signal<readonly MockInventoryDraftRow[]>([]);
  private readonly mockRows = computed(() => mockRowsOf(this.mockInventory()));
  protected readonly missesInventory = computed(() => this.mockRows().length === 0 && draftTestsInventory(this.draft()));

  protected readonly oracleMode = signal<BenchOracle['mode']>('scripted');
  protected readonly oracleAnswer = signal('');
  private readonly oracle = computed<BenchOracle>(() => {
    const mode = this.oracleMode();
    return mode === 'scripted' ? { mode, answer: this.oracleAnswer() } : { mode };
  });

  // -- The gate -----------------------------------------------------------------

  protected readonly gate = computed(() => benchGateOf(this.draft()));
  /** Read here for a typed sheet; a character's sheet is the server's, so its verdict comes back with a roll. */
  protected readonly verdict = computed(() => {
    const gate = this.gate();
    const sheet = this.typedSheet();
    if (!gate) return null;
    if (this.sheetMode() !== 'manual' || !sheet.ok) return this.rolls()[0]?.gate ?? null;
    const rows = this.mockRows();
    return evaluateToolGate(gate, sheet.value, this.progress(), rows.length > 0 ? mockInventoryContext(rows) : null);
  });

  // -- Dealing ------------------------------------------------------------------

  /** Whether the bench will deal at all. */
  protected readonly shut = computed(
    () =>
      !this.bench.valid() ||
      this.sheetError() !== null ||
      this.stateError() !== null ||
      mockInventoryProblem(this.mockInventory()) !== null,
  );
  protected readonly rolling = signal(false);
  /** The roll that is out asks the model itself. */
  protected readonly dealtLive = signal(false);
  protected readonly rollError = signal<string | null>(null);
  protected readonly rolls = signal<readonly BenchRoll[]>([]);

  protected readonly auditing = signal(false);
  protected readonly auditError = signal<string | null>(null);
  private readonly auditRun = signal<{ result: CustomToolAuditResult; dealtDraft: ToolDraft } | null>(null);
  protected readonly audit = computed(() => {
    const run = this.auditRun();
    if (!run) return null;
    const { result, dealtDraft } = run;
    const missing = reachableOutcomesMissingBrief(dealtDraft, result.outcomes);
    const runs = result.runs.toLocaleString();
    return {
      runs,
      summary: `${runs} draws · values ${formatValue(result.valueMin)}–${formatValue(result.valueMax)} · mean ${formatValue(result.valueMean)}`,
      rows: result.outcomes.map(({ index, hits, share }) => {
        const outcome = dealtDraft.outcomes[index];
        return {
          index,
          label: outcome?.catchAll ? 'otherwise' : `row ${index + 1}`,
          state: outcome?.state ?? '?',
          share: (share * 100).toFixed(1),
          width: Math.max(share * 100, hits > 0 ? 1 : 0),
          colour: `var(--qt-alert-${stateToken(outcome?.state)}-border)`,
          missesBrief: missing.includes(index),
          neverFired: hits === 0 && !outcome?.catchAll,
        };
      }),
    };
  });

  constructor() {
    // A character whose wardrobe is chosen elsewhere takes the chair here. The
    // one the editor opens on may arrive late, and does not push aside a sheet
    // already being typed.
    effect(() => {
      if (!this.chairId()) return;
      untracked(() => {
        if (this.bench.vantageChosen() || isBlankSheet(this.sheetText())) this.sheetMode.set('character');
      });
    });
    effect((onCleanup) => {
      if (!this.hasProgressions()) return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
  }

  protected seat(select: HTMLSelectElement): void {
    const characterId = takenChoice(select, this.chairId());
    if (characterId) this.bench.chooseVantage({ kind: 'character', characterId });
    else if (this.chairId()) this.bench.chooseVantage({ kind: 'none' });
  }

  protected async deal(): Promise<void> {
    if (this.shut() || this.rolling()) return;
    const dealtDraft = this.draft();
    const chairName =
      this.sheetMode() === 'character'
        ? (this.characters().find((character) => character.characterId === this.chairId())?.characterName ?? null)
        : null;
    this.rolling.set(true);
    this.dealtLive.set(dealtDraft.llmEnabled && this.oracleMode() === 'live');
    this.rollError.set(null);
    try {
      const result = await apiFetch<Omit<BenchRoll, 'dealtDraft' | 'chairName'>>('/api/v1/custom-tools?action=preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.hand(),
          private: this.isPrivate(),
          llm: previewOracleInput(dealtDraft.llmEnabled, this.oracle()),
        }),
      });
      this.rolls.update((rolls) => [{ ...result, dealtDraft, chairName }, ...rolls].slice(0, ROLLS_KEPT));
      this.matched.emit(dealtDraft.outcomes[result.outcomeIndex]?.id ?? null);
    } catch (error) {
      this.rollError.set(workbenchError(error, 'The bench could not oblige.'));
    } finally {
      this.rolling.set(false);
    }
  }

  protected async dealTenThousand(): Promise<void> {
    if (this.shut() || this.auditing()) return;
    const dealtDraft = this.draft();
    this.auditing.set(true);
    this.auditError.set(null);
    try {
      const result = await apiFetch<CustomToolAuditResult>('/api/v1/custom-tools?action=audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...this.hand(), llm: auditOracleInput(dealtDraft.llmEnabled, this.oracle()) }),
      });
      this.auditRun.set({ result, dealtDraft });
    } catch (error) {
      this.auditError.set(workbenchError(error, 'The bench could not oblige.'));
    } finally {
      this.auditing.set(false);
    }
  }

  /** What a roll and an audit are both dealt from. */
  private hand() {
    const state = this.mockState();
    const rows = this.mockRows();
    return {
      definition: this.definition(),
      params: coerceParamValues(this.specs(), this.values()),
      metadata: this.metadata(),
      state: state.ok ? state.value : undefined,
      inventory: rows.length > 0 ? rows : undefined,
    };
  }
}
