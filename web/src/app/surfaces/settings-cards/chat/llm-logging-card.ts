import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { DEFAULT_LLM_LOGGING_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { draftOf } from '../../../data/draft';
import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';

/**
 * The LLM Logging card: whether requests and replies are kept, and for how many
 * days. The port of `LLMLoggingSettingsComponent`.
 */
@Component({
  selector: 'qt-llm-logging-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="LLM Request Logging"
          subtitle="Log LLM API requests and responses for debugging and monitoring. Logs can be viewed per message in chats or on the Tools page."
        >
          <div class="space-y-3">
            <qt-boxed-toggle
              label="Enable Logging"
              [checked]="logging().enabled"
              [disabled]="saving()"
              (toggled)="edits.merge('llmLoggingSettings', { enabled: $event })"
            >
              Store LLM request/response data for each message. Useful for debugging and monitoring API usage.
            </qt-boxed-toggle>

            <div class="p-4 border qt-border-default rounded" [class.opacity-50]="!logging().enabled">
              <div class="flex items-center justify-between">
                <div class="flex-1">
                  <div class="font-medium">Keep LLM logs for</div>
                  <div class="qt-text-small">
                    Automatically delete LLM logs older than this many days. Set to 0 to keep them all.
                  </div>
                </div>
                <div class="flex items-center gap-2 ml-4">
                  <input
                    type="number"
                    aria-label="Keep LLM logs for, in days"
                    min="0"
                    max="365"
                    class="w-20 px-2 py-1 border qt-border-default rounded text-center"
                    [disabled]="saving() || !logging().enabled"
                    [qtValue]="days.value()"
                    (qtValueChange)="days.set($event)"
                    (blur)="commitDays()"
                    (keydown.enter)="commitDays()"
                  />
                  <span class="qt-text-secondary">days</span>
                </div>
              </div>
            </div>
          </div>

          <div class="mt-4 p-4 border qt-border-default rounded qt-bg-muted/50">
            <p class="qt-text-small qt-text-secondary">
              <strong>Privacy Note:</strong> LLM logs contain your conversations and API responses. They are stored locally in your database and included in backups. Logs are automatically cleaned up based on your retention settings.
            </p>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class LlmLoggingCard extends ChatSettingsCard {
  protected readonly logging = computed(() => this.row()?.llmLoggingSettings || DEFAULT_LLM_LOGGING_SETTINGS);
  protected readonly days = draftOf(() => String(this.logging().retentionDays));

  /**
   * Saved on leaving the field or Enter, never per keystroke (typing "60" over
   * "30" used to save 6 first). A blank is no change: 0 means unlimited, so it
   * is never read out of one.
   */
  protected commitDays(): void {
    const parsed = Number.parseInt(this.days.value(), 10);
    if (this.days.value().trim() === '' || Number.isNaN(parsed)) {
      this.days.reset();
      return;
    }
    const retentionDays = Math.min(365, Math.max(0, parsed));
    this.days.set(String(retentionDays));
    if (retentionDays !== this.logging().retentionDays) void this.edits.merge('llmLoggingSettings', { retentionDays });
  }
}
