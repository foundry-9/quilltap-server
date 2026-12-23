import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_ANSWER_CONFIRMATION_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Answer Confirmation card: whether a reply that leans on recollection or a
 * lookup is read against its sources before it lands. The port of
 * `AnswerConfirmationSettings`.
 */
@Component({
  selector: 'qt-answer-confirmation-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCard, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="Answer Confirmation"
          subtitle="Vet a character's looked-up answers against what they actually knew this turn"
        >
          <div class="space-y-3">
            <qt-settings-toggle-row
              heading="Confirm looked-up answers by default"
              [checked]="settings.answerConfirmationSettings?.enabled ?? fallback"
              [disabled]="saving()"
              (toggled)="edits.merge('answerConfirmationSettings', { enabled: $event })"
            >
              When a character&apos;s reply rests on their recollections or a lookup (a web search, a peek back through the conversation, or a document read), a swift second reader checks the reply for contradictions before it lands. Should something ring false, the character is asked to stand by their words or amend them — and every checked reply wears a small mark you can hover for the particulars. This adds a round-trip or two per qualifying turn, so it arrives switched off; enable it here, or for a particular project or chat.
            </qt-settings-toggle-row>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AnswerConfirmationCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_ANSWER_CONFIRMATION_SETTINGS.enabled ?? false;
}
