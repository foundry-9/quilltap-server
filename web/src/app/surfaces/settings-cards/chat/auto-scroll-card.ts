import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_AUTO_SCROLL_ON_RESPONSE_COMPLETE } from '@/lib/ui/settings/chat-settings-options';

import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Auto-Scroll card: whether the Salon follows a finished reply to its end.
 * The port of `AutoScrollSettings`.
 */
@Component({
  selector: 'qt-auto-scroll-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-toggle-row
          heading="Chase each reply to its end"
          [checked]="settings.autoScrollOnResponseComplete ?? fallback"
          [disabled]="saving()"
          (toggled)="edits.set('autoScrollOnResponseComplete', $event)"
        >
          When the parlour falls quiet at the close of a reply, this whisks you down to the very last word. Left unchecked (the default), the Salon holds its position so a lengthy soliloquy can&apos;t spirit your place away mid-read; a discreet &ldquo;jump to latest&rdquo; button appears whenever you&apos;ve wandered up the page. Sending a message of your own, and first opening a chat, always settle you at the bottom regardless.
        </qt-settings-toggle-row>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AutoScrollCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_AUTO_SCROLL_ON_RESPONSE_COMPLETE;
}
