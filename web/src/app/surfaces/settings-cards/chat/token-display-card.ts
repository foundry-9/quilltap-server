import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_TOKEN_DISPLAY_SETTINGS, TOKEN_DISPLAY_OPTIONS, type TokenDisplaySettings } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';

/**
 * The Token & Cost Display card. The port of `TokenDisplaySettingsComponent`.
 */
@Component({
  selector: 'qt-token-display-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="Token & Cost Display"
          subtitle="Control the visibility of token usage and cost information in chats. Enabling these options helps you track your API usage and costs."
        >
          <div class="space-y-3">
            @for (option of options; track option.key) {
              <qt-boxed-toggle
                [label]="option.label"
                [checked]="(settings.tokenDisplaySettings ?? fallback)[option.key]"
                [disabled]="saving()"
                (toggled)="save(option.key, $event)"
              >{{ option.description }}</qt-boxed-toggle>
            }
          </div>

          <div class="mt-4 p-4 border qt-border-default rounded qt-bg-muted/50">
            <p class="qt-text-small qt-text-secondary">
              <strong>Note:</strong> Cost estimates are based on pricing data from OpenRouter when available, or fallback pricing for other providers. Actual costs may vary slightly.
            </p>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class TokenDisplayCard extends ChatSettingsCard {
  protected readonly options = TOKEN_DISPLAY_OPTIONS;
  protected readonly fallback = DEFAULT_TOKEN_DISPLAY_SETTINGS;

  protected save(key: keyof TokenDisplaySettings, shown: boolean): void {
    void this.edits.merge('tokenDisplaySettings', { [key]: shown });
  }
}
