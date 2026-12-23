import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { AutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint';
import {
  parseAutonomousNumber,
  tryCronNextRun,
  visibilityDefaultLabel,
  type AutonomousNumberField,
} from '@/lib/ui/new-chat/autonomous-room';
import type { NewChatAutonomousState } from '@/lib/ui/new-chat/types';

/**
 * An autonomous room's schedule, budget, visibility and destructive-tool
 * policy: the port of `AutonomousRoomCard`
 * (`components/new-chat/AutonomousRoomCard.tsx`). Shared by the New Chat form
 * and the Edit Enclave dialog (`qt-edit-enclave-modal`).
 *
 * It holds nothing: it draws `value`, in hours and minutes, and says what to
 * change with `changed`. Whoever saves converts the units.
 *
 * The number fields write back what they understood, as React's controlled
 * inputs do: letters vanish as they are typed, and so does a decimal point
 * with nothing after it.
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
        pattern="[0-9]*"
        [value]="shown('scheduleFreshnessHours')"
        [disabled]="disabled()"
        [placeholder]="freshnessPlaceholder()"
        class="qt-input w-32"
        (input)="setNumber('scheduleFreshnessHours', freshness)"
      />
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
            (input)="setNumber('budgetMaxTurns', turns)"
          />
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
            (input)="setNumber('budgetMaxTokens', tokens)"
          />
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
            (input)="setNumber('budgetMaxWallClockMinutes', wall)"
          />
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
            (input)="setNumber('budgetEstimatedSpendCapUSD', spend)"
          />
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

  /** What to change. */
  readonly changed = output<Partial<NewChatAutonomousState>>();

  protected readonly schedule = computed(() => tryCronNextRun(this.value().scheduleCron));
  protected readonly alwaysRefuse = computed(() => this.settingsHint()?.destructiveToolPolicy === 'always_refuse');
  protected readonly defaultVisibility = computed(() => visibilityDefaultLabel(this.settingsHint()?.visibilityDefault));
  protected readonly freshnessPlaceholder = computed(() => {
    const hours = this.settingsHint()?.defaultFreshnessHours;
    return hours ? `${hours} (your default)` : '12';
  });

  protected shown(field: AutonomousNumberField): string {
    return asText(this.value()[field]);
  }

  protected setNumber(field: AutonomousNumberField, box: HTMLInputElement): void {
    const parsed = parseAutonomousNumber(field, box.value);
    this.changed.emit({ [field]: parsed });
    // The value may not have changed, and then no binding would write it back.
    const text = asText(parsed);
    if (box.value !== text) box.value = text;
  }
}

function asText(value: number | null): string {
  return value === null ? '' : String(value);
}
