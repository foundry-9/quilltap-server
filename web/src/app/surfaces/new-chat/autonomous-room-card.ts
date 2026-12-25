import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';

import type { AutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint';
import {
  autonomousNumberText,
  tryCronNextRun,
  typeAutonomousNumber,
  unreadableAutonomousFields,
  visibilityDefaultLabel,
  type AutonomousNumberField,
} from '@/lib/ui/new-chat/autonomous-room';
import type { NewChatAutonomousState } from '@/lib/ui/new-chat/types';

/**
 * An autonomous room's schedule, budget, visibility and destructive-tool
 * policy. Shared by the New Chat form and the Edit Enclave dialog
 * (`qt-edit-enclave-modal`).
 *
 * It holds nothing: it draws `value`, in hours and minutes, and says what to
 * change with `changed`. Whoever saves converts the units.
 *
 * A number field is never rewritten while it is typed in: `2.` on the way to
 * `2.50` stays as it is. The words go up with the value they come to, and
 * whoever saves must not while `unreadableAutonomousFields` names a field. A
 * note under the field says so once it is left, or a save is refused.
 */
@Component({
  selector: 'qt-autonomous-room-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block rounded-xl border qt-border-default qt-bg-card p-6 space-y-5' },
  template: `
    <h3 class="qt-section-title">Autonomous Room</h3>

    <div>
      <label for="autonomous-cron" class="mb-2 qt-label">Schedule (cron, optional)</label>
      <input
        #cron
        id="autonomous-cron"
        type="text"
        [value]="value().scheduleCron"
        [disabled]="disabled()"
        placeholder="0 4 * * *"
        class="qt-input font-mono"
        (input)="changed.emit({ scheduleCron: cron.value })"
      />
      <p class="mt-1 qt-text-xs qt-text-muted">
        Five-field cron in instance-local time (minute hour dom month dow). Leave blank to run only when started manually.
      </p>
      @if (value().scheduleCron.trim().length > 0) {
        @if (schedule(); as result) {
          @if (!result.ok) {
            <p class="mt-1 qt-text-xs qt-text-destructive">Invalid cron: {{ result.error }}</p>
          } @else if (result.next) {
            <p class="mt-1 qt-text-xs qt-text-secondary">Next run: {{ result.next.toLocaleString() }}</p>
          } @else {
            <p class="mt-1 qt-text-xs qt-text-muted">Parses, but never fires from now.</p>
          }
        }
      }
    </div>

    <div>
      <label for="autonomous-freshness" class="mb-2 qt-label">Catch-up freshness window (hours)</label>
      <input
        #freshness
        id="autonomous-freshness"
        type="text"
        inputmode="numeric"
        [value]="shown('scheduleFreshnessHours')"
        [disabled]="disabled()"
        [placeholder]="freshnessPlaceholder()"
        class="qt-input w-32"
        [attr.aria-invalid]="refused('scheduleFreshnessHours') ? 'true' : null"
        [attr.aria-describedby]="refused('scheduleFreshnessHours') ? 'autonomous-freshness-refused' : null"
        (input)="setNumber('scheduleFreshnessHours', freshness.value)"
        (blur)="leave()"
      />
      @if (refused('scheduleFreshnessHours')) {
        <p id="autonomous-freshness-refused" class="mt-1 qt-text-xs qt-text-destructive" role="alert">A whole number of hours above nought, if you please, such as 12, or nothing at all.</p>
      }
      <p class="mt-1 qt-text-xs qt-text-muted">
        How long after a missed scheduled slot the scheduler should still consider catching up. Blank = your default.
      </p>
    </div>

    <div>
      <p class="mb-2 qt-label">Budget caps (per run)</p>
      <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
        <div>
          <label for="autonomous-budget-turns" class="block qt-text-xs qt-text-muted mb-1">Max turns</label>
          <input
            #turns
            id="autonomous-budget-turns"
            type="text"
            inputmode="numeric"
            [value]="shown('budgetMaxTurns')"
            [disabled]="disabled()"
            placeholder="(none)"
            class="qt-input"
            [attr.aria-invalid]="refused('budgetMaxTurns') ? 'true' : null"
            [attr.aria-describedby]="refused('budgetMaxTurns') ? 'autonomous-budget-turns-refused' : null"
            (input)="setNumber('budgetMaxTurns', turns.value)"
            (blur)="leave()"
          />
          @if (refused('budgetMaxTurns')) {
            <p id="autonomous-budget-turns-refused" class="mt-1 qt-text-xs qt-text-destructive" role="alert">A whole number above nought, if you please, such as 40, or nothing at all.</p>
          }
        </div>
        <div>
          <label for="autonomous-budget-tokens" class="block qt-text-xs qt-text-muted mb-1">Max tokens</label>
          <input
            #tokens
            id="autonomous-budget-tokens"
            type="text"
            inputmode="numeric"
            [value]="shown('budgetMaxTokens')"
            [disabled]="disabled()"
            placeholder="(none)"
            class="qt-input"
            [attr.aria-invalid]="refused('budgetMaxTokens') ? 'true' : null"
            [attr.aria-describedby]="refused('budgetMaxTokens') ? 'autonomous-budget-tokens-refused' : null"
            (input)="setNumber('budgetMaxTokens', tokens.value)"
            (blur)="leave()"
          />
          @if (refused('budgetMaxTokens')) {
            <p id="autonomous-budget-tokens-refused" class="mt-1 qt-text-xs qt-text-destructive" role="alert">A whole number above nought, if you please, such as 1,000,000, or nothing at all.</p>
          }
        </div>
        <div>
          <label for="autonomous-budget-wall" class="block qt-text-xs qt-text-muted mb-1">Max wall-clock (min)</label>
          <input
            #wall
            id="autonomous-budget-wall"
            type="text"
            inputmode="numeric"
            [value]="shown('budgetMaxWallClockMinutes')"
            [disabled]="disabled()"
            placeholder="(none)"
            class="qt-input"
            [attr.aria-invalid]="refused('budgetMaxWallClockMinutes') ? 'true' : null"
            [attr.aria-describedby]="refused('budgetMaxWallClockMinutes') ? 'autonomous-budget-wall-refused' : null"
            (input)="setNumber('budgetMaxWallClockMinutes', wall.value)"
            (blur)="leave()"
          />
          @if (refused('budgetMaxWallClockMinutes')) {
            <p id="autonomous-budget-wall-refused" class="mt-1 qt-text-xs qt-text-destructive" role="alert">A whole number above nought, if you please, such as 30, or nothing at all.</p>
          }
        </div>
        <div class="col-span-2 md:col-span-3">
          <label for="autonomous-budget-spend" class="block qt-text-xs qt-text-muted mb-1">Spend cap (USD, optional)</label>
          <input
            #spend
            id="autonomous-budget-spend"
            type="text"
            inputmode="decimal"
            [value]="shown('budgetEstimatedSpendCapUSD')"
            [disabled]="disabled()"
            placeholder="(none)"
            class="qt-input w-40"
            [attr.aria-invalid]="refused('budgetEstimatedSpendCapUSD') ? 'true' : null"
            [attr.aria-describedby]="refused('budgetEstimatedSpendCapUSD') ? 'autonomous-budget-spend-refused' : null"
            (input)="setNumber('budgetEstimatedSpendCapUSD', spend.value)"
            (blur)="leave()"
          />
          @if (refused('budgetEstimatedSpendCapUSD')) {
            <p id="autonomous-budget-spend-refused" class="mt-1 qt-text-xs qt-text-destructive" role="alert">A sum in dollars above nought, if you please, such as 2.50, or nothing at all.</p>
          }
        </div>
      </div>
      <p class="mt-1 qt-text-xs qt-text-muted">
        The first cap to be reached draws the run toward its close; leave any blank to skip that cap.
        A cap is a courteous boundary, mind, and not a brick wall: should a run spend its allowance so
        abruptly that the near-end warning never sounds, the company are granted one last turn — a single
        grace round, a touch over budget — to bring the scene to a graceful rest rather than be cut off
        mid-sentence.
      </p>
      <label class="flex items-start gap-2 cursor-pointer mt-3">
        <input
          #dear
          type="checkbox"
          [checked]="value().budgetExcludeCacheHits"
          [disabled]="disabled()"
          class="qt-checkbox mt-1"
          (change)="changed.emit({ budgetExcludeCacheHits: dear.checked })"
        />
        <span>
          <span class="qt-text-small font-medium qt-text">Count only the dear tokens</span>
          <span class="block qt-text-xs qt-text-muted mt-1">
            When ticked, the token cap tallies only the costly cache-miss input and the
            completion — the tokens you truly pay full freight for. Untick it to count
            every token against the cap, prompt-cache hits and all, as the ledger once did.
          </span>
        </span>
      </label>
    </div>

    <div>
      <p class="mb-2 qt-label">Visibility</p>
      <div class="space-y-1.5">
        <label class="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="autonomous-visibility"
            [checked]="value().runVisibility === null"
            [disabled]="disabled()"
            class="qt-radio mt-1"
            (change)="changed.emit({ runVisibility: null })"
          />
          <span class="qt-text-small">
            Inherit your default <span class="qt-text-muted">(currently: {{ defaultVisibility() }})</span>
          </span>
        </label>
        <label class="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="autonomous-visibility"
            [checked]="value().runVisibility === 'owner_only'"
            [disabled]="disabled()"
            class="qt-radio mt-1"
            (change)="changed.emit({ runVisibility: 'owner_only' })"
          />
          <span class="qt-text-small">Owner only — hidden from the main Salon list</span>
        </label>
        <label class="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="autonomous-visibility"
            [checked]="value().runVisibility === 'household'"
            [disabled]="disabled()"
            class="qt-radio mt-1"
            (change)="changed.emit({ runVisibility: 'household' })"
          />
          <span class="qt-text-small">Household — visible per chat-sharing rules</span>
        </label>
        <label class="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="autonomous-visibility"
            [checked]="value().runVisibility === 'open'"
            [disabled]="disabled()"
            class="qt-radio mt-1"
            (change)="changed.emit({ runVisibility: 'open' })"
          />
          <span class="qt-text-small">Open — always visible in the Salon list</span>
        </label>
      </div>
    </div>

    <div>
      <label class="flex items-start gap-2 cursor-pointer">
        <input
          #destructive
          type="checkbox"
          [checked]="value().runDestructiveToolsAllowed && !alwaysRefuse()"
          [disabled]="disabled() || alwaysRefuse()"
          class="qt-checkbox mt-1"
          (change)="changed.emit({ runDestructiveToolsAllowed: destructive.checked })"
        />
        <span>
          <span class="qt-text-small font-medium qt-text">Pre-authorize destructive tools</span>
          <span class="block qt-text-xs qt-text-muted mt-1">
            Allows tools like <code>doc_delete_file</code> and <code>doc_delete_folder</code> in this room.
            @if (alwaysRefuse()) {
              Your user-level policy is set to <em>always refuse</em>; this cannot be overridden per room.
            }
          </span>
        </span>
      </label>
    </div>
  `,
})
export class AutonomousRoomCard {
  readonly value = input.required<NewChatAutonomousState>();
  /** The operator's autonomous-room defaults, once they are known. */
  readonly settingsHint = input<AutonomousSettingsHint>();
  readonly disabled = input(false);
  /** How many times a save has been refused: each one notes every field that cannot be read. */
  readonly refusals = input(0);

  /** What to change. */
  readonly changed = output<Partial<NewChatAutonomousState>>();

  protected readonly schedule = computed(() => tryCronNextRun(this.value().scheduleCron));
  protected readonly alwaysRefuse = computed(() => this.settingsHint()?.destructiveToolPolicy === 'always_refuse');
  protected readonly defaultVisibility = computed(() => visibilityDefaultLabel(this.settingsHint()?.visibilityDefault));
  protected readonly freshnessPlaceholder = computed(() => {
    const hours = this.settingsHint()?.defaultFreshnessHours;
    return hours ? `${hours} (your default)` : '12';
  });

  private readonly unreadable = computed(() => unreadableAutonomousFields(this.value()));
  /** The fields left, or refused, with something in them that cannot be read. */
  private readonly noted = signal<readonly AutonomousNumberField[]>([]);

  constructor() {
    // Also as the card opens on words typed before it was put away.
    effect(() => {
      this.refusals();
      untracked(() => this.noted.set(this.unreadable()));
    });
  }

  protected shown(field: AutonomousNumberField): string {
    return autonomousNumberText(this.value(), field);
  }

  protected refused(field: AutonomousNumberField): boolean {
    return this.noted().includes(field) && this.unreadable().includes(field);
  }

  protected setNumber(field: AutonomousNumberField, text: string): void {
    this.changed.emit(typeAutonomousNumber(this.value(), field, text));
  }

  /** Whatever is still unreadable is noted; what was mended is forgotten. */
  protected leave(): void {
    this.noted.set(this.unreadable());
  }
}
