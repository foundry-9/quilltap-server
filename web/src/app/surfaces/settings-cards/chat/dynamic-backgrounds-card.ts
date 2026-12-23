import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { DYNAMIC_BACKGROUND_REFRESH_MAX, DYNAMIC_BACKGROUND_REFRESH_MIN } from '@/lib/schemas/settings.types';
import { parseRefreshMinutes } from '@/lib/ui/settings/card-fields';
import { DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { draftOf } from '../../../data/draft';
import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';

/**
 * The Dynamic Backgrounds card: the changing collage behind the home, project
 * and character pages, whether an uncensored desk's pictures may join it, and how
 * long each one stays. The server enforces the second; this records the choice.
 * The port of `DynamicBackgroundsSettings`.
 */
@Component({
  selector: 'qt-dynamic-backgrounds-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="Dynamic Backgrounds"
          subtitle="A changing collage of your own pictures behind the home, project and character pages"
        >
          <div class="space-y-6">
            <div class="flex items-start gap-3 p-4 border qt-border-default rounded">
              <input
                id="dynamic-backgrounds-enabled"
                type="checkbox"
                class="qt-checkbox mt-1"
                [qtChecked]="current().enabled"
                [disabled]="saving()"
                (qtCheckedChange)="edits.merge('dynamicBackgrounds', { enabled: $event })"
              />
              <div class="flex-1">
                <label for="dynamic-backgrounds-enabled" class="font-medium qt-text cursor-pointer">Dynamic backgrounds</label>
                <div class="qt-text-small mt-1">
                  Have the house paper the walls of the home parlour, each project and each character with a collage of the pictures already painted for them — story backgrounds for the first two, avatar sittings for the third — and rehang it every few minutes. Fewer than three pictures, and the walls stay as they are.
                </div>
              </div>
            </div>

            @if (current().enabled) {
              <div class="flex items-start gap-3 p-4 border qt-border-default rounded">
                <input
                  id="dynamic-backgrounds-allow-uncensored"
                  type="checkbox"
                  class="qt-checkbox mt-1"
                  [qtChecked]="current().allowUncensored"
                  [disabled]="saving()"
                  (qtCheckedChange)="edits.merge('dynamicBackgrounds', { allowUncensored: $event })"
                />
                <div class="flex-1">
                  <label for="dynamic-backgrounds-allow-uncensored" class="font-medium qt-text cursor-pointer">Allow uncensored images</label>
                  <div class="qt-text-small mt-1">
                    Let pictures drawn at the Concierge&apos;s uncensored desk onto the walls. With this off, they are kept in the back room. Pictures painted before Quilltap 4.14 carry no record of which desk drew them; those are left out only when a chat they belong to is Unmoderated or was flagged — a guess, and an imperfect one.
                  </div>
                </div>
              </div>

              <div class="space-y-2">
                <label for="dynamic-backgrounds-refresh-minutes" class="block font-medium qt-text">Minutes between changes</label>
                <p class="qt-text-small">
                  How long each collage hangs before the staff take it down and put up another ({{ min }}–{{ max }}).
                </p>
                <input
                  id="dynamic-backgrounds-refresh-minutes"
                  type="number"
                  inputmode="numeric"
                  step="1"
                  class="qt-input w-32"
                  [min]="min"
                  [max]="max"
                  [disabled]="saving()"
                  [qtValue]="minutes.value()"
                  (qtValueChange)="minutes.set($event)"
                  (blur)="commitMinutes()"
                  (keydown.enter)="$event.preventDefault(); commitMinutes()"
                />
              </div>
            }
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class DynamicBackgroundsCard extends ChatSettingsCard {
  protected readonly min = DYNAMIC_BACKGROUND_REFRESH_MIN;
  protected readonly max = DYNAMIC_BACKGROUND_REFRESH_MAX;
  protected readonly current = computed(() => ({
    ...DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS,
    ...this.row()?.dynamicBackgrounds,
  }));
  /** A draft, so a refetch never overwrites what is being typed (#170). */
  protected readonly minutes = draftOf(() => String(this.current().refreshMinutes));

  protected commitMinutes(): void {
    const refreshMinutes = parseRefreshMinutes(this.minutes.value());
    if (refreshMinutes === null) {
      this.minutes.reset();
      return;
    }
    this.minutes.set(String(refreshMinutes));
    if (refreshMinutes !== this.current().refreshMinutes) void this.edits.merge('dynamicBackgrounds', { refreshMinutes });
  }
}
