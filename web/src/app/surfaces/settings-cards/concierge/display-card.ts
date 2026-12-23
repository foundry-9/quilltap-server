import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { SettingsToggleRow } from '../shared/settings-toggle-row';
import { ConciergeCard } from './concierge-card';

const DISPLAY_MODES = [
  { value: 'SHOW', label: 'Show', description: 'Flagged content is shown normally.' },
  { value: 'BLUR', label: 'Blur', description: 'Flagged content is blurred until you click to reveal it.' },
  { value: 'COLLAPSE', label: 'Collapse', description: 'Flagged content is folded away behind a placeholder.' },
];

/**
 * The Display card: how flagged or Unmoderated content looks in the Salon while
 * the Concierge is on duty. The port of `DisplayCard`
 * (`components/settings/concierge-settings/`).
 */
@Component({
  selector: 'qt-display-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings failure="Failed to load the Concierge's settings">
      <ng-template qtChatSettingsLoaded>
        <div class="space-y-6">
          <div class="space-y-2">
            <label for="concierge-display-mode" class="block qt-text-label">Flagged content</label>
            <select
              id="concierge-display-mode"
              class="qt-select"
              [qtValue]="concierge().display.mode"
              [disabled]="saving()"
              (qtValueChange)="edits.concierge({ display: { mode: $any($event) } })"
            >
              @for (option of modes; track option.value) {
                <option [value]="option.value">{{ option.label }}</option>
              }
            </select>
            @if (chosen(); as mode) {
              <p class="qt-text-small">{{ mode.description }}</p>
            }
          </div>

          <qt-settings-toggle-row
            heading="Show warning badges"
            [checked]="concierge().display.showWarningBadges"
            [disabled]="saving()"
            (toggled)="edits.concierge({ display: { showWarningBadges: $event } })"
          >
            Display category badges on flagged messages.
          </qt-settings-toggle-row>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class DisplayCard extends ConciergeCard {
  protected readonly modes = DISPLAY_MODES;
  protected readonly chosen = computed(() => this.modes.find((mode) => mode.value === this.concierge().display.mode));
}
