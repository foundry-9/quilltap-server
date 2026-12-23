import { ChangeDetectionStrategy, Component } from '@angular/core';

import { AVATAR_MODES, AVATAR_STYLES } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';

/**
 * The Avatars card: when a message shows one, and its shape everywhere. The port
 * of `AvatarSettings`.
 */
@Component({
  selector: 'qt-avatar-settings-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="Message Avatar Display"
          subtitle="Control how avatars are displayed in chat messages"
        >
          <div class="space-y-3">
            @for (option of modes; track option.value) {
              <label
                class="flex items-start gap-3 p-4 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
              >
                <input
                  type="radio"
                  name="avatarDisplayMode"
                  class="mt-1"
                  [value]="option.value"
                  [qtChecked]="settings.avatarDisplayMode === option.value"
                  [disabled]="saving()"
                  (qtCheckedChange)="edits.set('avatarDisplayMode', option.value)"
                />
                <div class="flex-1">
                  <div class="font-medium">{{ option.label }}</div>
                  <div class="qt-text-small">{{ option.description }}</div>
                </div>
              </label>
            }
          </div>
        </qt-settings-card>

        <qt-settings-card
          title="Avatar Display Style"
          subtitle="Choose how avatars are shaped and displayed throughout the application"
        >
          <div class="space-y-3">
            @for (option of styles; track option.value) {
              <label
                class="flex items-start gap-3 p-4 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
              >
                <input
                  type="radio"
                  name="avatarDisplayStyle"
                  class="mt-1"
                  [value]="option.value"
                  [qtChecked]="settings.avatarDisplayStyle === option.value"
                  [disabled]="saving()"
                  (qtCheckedChange)="edits.set('avatarDisplayStyle', option.value)"
                />
                <div class="flex-1">
                  <div class="font-medium">{{ option.label }}</div>
                  <div class="qt-text-small">{{ option.description }}</div>
                </div>
                <div class="text-3xl">{{ option.preview }}</div>
              </label>
            }
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AvatarSettingsCard extends ChatSettingsCard {
  protected readonly modes = AVATAR_MODES;
  protected readonly styles = AVATAR_STYLES;
}
