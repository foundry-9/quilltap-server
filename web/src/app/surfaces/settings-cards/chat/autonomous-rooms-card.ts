import { ChangeDetectionStrategy, Component, computed, linkedSignal, signal } from '@angular/core';

import { DEFAULT_AUTONOMOUS_ROOM_SETTINGS } from '@/lib/ui/settings/chat-settings-options';
import { parseWholeNumber } from '@/lib/ui/typed-numbers';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The Autonomous Rooms card: the defaults every room starts from and the daily
 * ceiling over them all.
 */
@Component({
  selector: 'qt-autonomous-rooms-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <div class="space-y-4">
          <label class="block">
            <span class="font-medium qt-text">Daily token budget</span>
            <span class="block qt-text-small mt-1 mb-2">
              Caps the cumulative input + output tokens spent across every autonomous room you own, rolled over at instance-local midnight. Leave blank for no cap. Pilot value: 1,000,000.
            </span>
            <div class="flex items-center gap-2">
              <input
                #budgetField
                type="text"
                inputmode="numeric"
                class="qt-input w-48"
                aria-label="Daily token budget"
                placeholder="(no cap)"
                [disabled]="saving()"
                [qtValue]="budget()"
                (qtValueChange)="budget.set($event)"
                (qtCommit)="commitBudget()"
                (keydown.enter)="budgetField.blur()"
              />
              <span class="qt-text-small">tokens / day</span>
            </div>
            @if (refused() === 'budget') {
              <span class="block mt-1 qt-text-small qt-text-destructive" role="alert">A budget wants a plain whole number, such as 1,000,000, or nothing at all. The one on file stands.</span>
            }
          </label>

          <label class="block">
            <span class="font-medium qt-text">Default freshness window</span>
            <span class="block qt-text-small mt-1 mb-2">
              How long after a missed scheduled run the scheduler should still consider catching up, in hours. Per-room overrides are honored. Default: 12 hours.
            </span>
            <div class="flex items-center gap-2">
              <input
                #hoursField
                type="text"
                inputmode="numeric"
                class="qt-input w-24"
                aria-label="Freshness window in hours"
                [disabled]="saving()"
                [qtValue]="hours()"
                (qtValueChange)="hours.set($event)"
                (qtCommit)="commitHours()"
                (keydown.enter)="hoursField.blur()"
              />
              <span class="qt-text-small">hours</span>
            </div>
            @if (refused() === 'hours') {
              <span class="block mt-1 qt-text-small qt-text-destructive" role="alert">The hours want a plain whole number, such as 12. The figure on file stands.</span>
            }
          </label>

          <label class="block">
            <span class="font-medium qt-text">Default visibility</span>
            <span class="block qt-text-small mt-1 mb-2">
              Where new autonomous rooms appear by default. Per-room overrides are honored at creation.
            </span>
            <select
              class="qt-input"
              [qtValue]="settings.autonomousRoomSettings?.visibilityDefault ?? fallback.visibilityDefault"
              [disabled]="saving()"
              (qtValueChange)="edits.merge('autonomousRoomSettings', { visibilityDefault: $any($event) })"
            >
              <option value="owner_only">Owner only — hidden from the main Salon list</option>
              <option value="household">Household — visible per chat-sharing rules</option>
              <option value="open">Open — visible in the main Salon list</option>
            </select>
          </label>

          <label class="block">
            <span class="font-medium qt-text">Destructive-tool policy</span>
            <span class="block qt-text-small mt-1 mb-2">
              Acts as a ceiling: <em>Always refuse</em> blocks destructive tools across every autonomous room regardless of per-room settings; <em>Opt in per room</em> honors a room&rsquo;s explicit pre-authorization.
            </span>
            <select
              class="qt-input"
              [qtValue]="settings.autonomousRoomSettings?.destructiveToolPolicy ?? fallback.destructiveToolPolicy"
              [disabled]="saving()"
              (qtValueChange)="edits.merge('autonomousRoomSettings', { destructiveToolPolicy: $any($event) })"
            >
              <option value="always_refuse">Always refuse — destructive tools never available</option>
              <option value="opt_in_per_room">Opt in per room — honor per-room authorization</option>
            </select>
          </label>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AutonomousRoomsCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_AUTONOMOUS_ROOM_SETTINGS;
  private readonly stored = computed(() => this.row()?.autonomousRoomSettings);
  private readonly savedBudget = computed(() => String(this.stored()?.dailyTokenBudget ?? ''));
  private readonly savedHours = computed(() =>
    String(Math.round((this.stored()?.defaultFreshnessWindowMs ?? this.fallback.defaultFreshnessWindowMs) / HOUR_MS)),
  );
  /** Each number is typed here and saved on blur; it starts again only when what is stored changes. */
  protected readonly budget = linkedSignal(() => this.savedBudget());
  protected readonly hours = linkedSignal(() => this.savedHours());

  /** The field whose last entry was no number, and was put back. */
  protected readonly refused = signal<'budget' | 'hours' | null>(null);

  protected commitBudget(): void {
    const typed = this.budget().trim();
    const dailyTokenBudget = typed === '' ? null : parseWholeNumber(typed);
    if (typed !== '' && !dailyTokenBudget) {
      this.refused.set('budget');
      this.budget.set(this.savedBudget());
      return;
    }
    this.refused.set(null);
    void this.edits.merge('autonomousRoomSettings', { dailyTokenBudget });
  }

  protected commitHours(): void {
    const hours = parseWholeNumber(this.hours());
    if (!hours) {
      this.refused.set('hours');
      this.hours.set(this.savedHours());
      return;
    }
    this.refused.set(null);
    void this.edits.merge('autonomousRoomSettings', { defaultFreshnessWindowMs: hours * HOUR_MS });
  }
}
