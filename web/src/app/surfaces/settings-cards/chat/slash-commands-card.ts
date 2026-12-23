import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_COMPOSER_SLASH_COMMANDS } from '@/lib/ui/settings/chat-settings-options';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Slash Commands card: whether `/` opens the command menu in the Salon composer.
 * The port of `ComposerSlashCommandsSettings`.
 */
@Component({
  selector: 'qt-slash-commands-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-toggle-row
          heading="Slash commands"
          [checked]="settings.composerSlashCommands ?? fallback"
          [disabled]="saving()"
          (toggled)="edits.set('composerSlashCommands', $event)"
        >
          Type <code>/</code> at the start of a word to run a tool or open a composer action. The gutter buttons and the sidebar are never affected.
        </qt-settings-toggle-row>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class SlashCommandsCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_COMPOSER_SLASH_COMMANDS;
}
