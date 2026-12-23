import { ChangeDetectionStrategy, Component } from '@angular/core';

import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';
import { ConciergeCard } from './concierge-card';

/**
 * The On Duty card: the Concierge's master switch. Off, he does nothing at all,
 * and every chat's own Concierge select is dead until he returns. The port of
 * `OnDutyCard` (`components/settings/concierge-settings/`).
 */
@Component({
  selector: 'qt-on-duty-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings failure="Failed to load the Concierge's settings">
      <ng-template qtChatSettingsLoaded>
        <div class="space-y-3">
          <qt-settings-toggle-row
            heading="The Concierge is on duty"
            [checked]="concierge().enabled"
            [disabled]="saving()"
            (toggled)="edits.concierge({ enabled: $event })"
          >
            When a provider declines a Moderated chat, the Concierge carries the request to the uncensored desk, says so in the chat, and may move the chat to Unmoderated after repeated refusals. Turn him off and nothing is rerouted, announced, switched or screened; every chat is answered by its own provider alone, and the per-chat Concierge select is disabled.
          </qt-settings-toggle-row>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class OnDutyCard extends ConciergeCard {}
