import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { draftOf } from '../../../data/draft';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { ConciergeCard } from './concierge-card';

const NEW_CHAT_STATES = [
  {
    value: 'moderated',
    label: 'Moderated',
    description: 'New chats go to their own provider first; the Concierge steps in only when it refuses.',
  },
  {
    value: 'unmoderated',
    label: 'Unmoderated',
    description: 'New chats go straight to the uncensored desk from the first message.',
  },
];

/**
 * The Refusals card: how many refusals move a chat to Unmoderated, and the state
 * a new chat starts in. The port of `RefusalsCard`
 * (`components/settings/concierge-settings/`).
 */
@Component({
  selector: 'qt-refusals-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings failure="Failed to load the Concierge's settings">
      <ng-template qtChatSettingsLoaded>
        <div class="space-y-6">
          <div class="space-y-2">
            <label for="concierge-auto-switch-after-refusals" class="block qt-text-label">
              Switch a chat to Unmoderated after this many refusals (0 = never)
            </label>
            <input
              id="concierge-auto-switch-after-refusals"
              type="number"
              min="0"
              max="10"
              step="1"
              class="qt-input w-24"
              [qtValue]="refusals.value()"
              (qtValueChange)="refusals.set($event)"
              (blur)="commit()"
              (keydown.enter)="commit()"
            />
            <p class="qt-text-small">
              Counts only refusals a provider actually states on a Moderated chat. When the tally is reached the Concierge moves the whole chat to Unmoderated and says so; returning the chat to Moderated clears it. Locked chats are never switched.
            </p>
          </div>

          <div class="space-y-2">
            <label for="concierge-new-chats-start-as" class="block qt-text-label">New chats start as</label>
            <select
              id="concierge-new-chats-start-as"
              class="qt-select"
              [qtValue]="concierge().newChatsStartAs"
              [disabled]="saving()"
              (qtValueChange)="edits.concierge({ newChatsStartAs: $any($event) })"
            >
              @for (option of states; track option.value) {
                <option [value]="option.value">{{ option.label }}</option>
              }
            </select>
            @if (chosen(); as state) {
              <p class="qt-text-small">{{ state.description }}</p>
            }
          </div>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class RefusalsCard extends ConciergeCard {
  protected readonly states = NEW_CHAT_STATES;
  protected readonly chosen = computed(() => this.states.find((one) => one.value === this.concierge().newChatsStartAs));
  protected readonly refusals = draftOf(() => String(this.concierge().autoSwitchAfterRefusals));

  /**
   * Saved on leaving the field or Enter, never per keystroke: typing "10" used
   * to save 1, rest the field for that save and lose the 0 (#250). The field is
   * not rested while a save is under way.
   */
  protected commit(): void {
    const parsed = Number.parseInt(this.refusals.value(), 10);
    if (this.refusals.value().trim() === '' || Number.isNaN(parsed)) {
      this.refusals.reset();
      return;
    }
    const autoSwitchAfterRefusals = Math.min(10, Math.max(0, parsed));
    this.refusals.set(String(autoSwitchAfterRefusals));
    if (autoSwitchAfterRefusals !== this.concierge().autoSwitchAfterRefusals) {
      void this.edits.concierge({ autoSwitchAfterRefusals });
    }
  }
}
