import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { DEFAULT_COMPOSITION_MODE_DEFAULT } from '@/lib/ui/settings/chat-settings-options';

import { TouchReturnSetting } from '../../../editor/touch-return';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { SettingsToggleRow } from '../shared/settings-toggle-row';

/**
 * The Composition Mode card: how a new chat reads Enter, and what Return does on
 * a touch keyboard. The port of `CompositionModeDefaultSettings` and
 * `TouchReturnSettings`. The second is this browser's own setting, kept here and
 * not with the instance's, because it describes the device in hand.
 */
@Component({
  selector: 'qt-composition-mode-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-boxed-toggle
          label="Start New Chats in Composition Mode"
          labelClass="font-medium qt-text"
          textClass="qt-text-small mt-1"
          [checked]="settings.compositionModeDefault ?? fallback"
          [disabled]="saving()"
          (toggled)="edits.set('compositionModeDefault', $event)"
        >
          When enabled, new chats begin in composition mode: Enter inserts a newline and Ctrl/Cmd+Enter sends. When disabled, new chats begin in chat mode: Enter sends and Shift+Enter inserts a newline. You can still toggle composition mode per-chat from the composer toolbar.
        </qt-boxed-toggle>
        <qt-settings-toggle-row
          heading="On touch screens, Return adds a new line"
          [checked]="touch.touchReturn() === 'newline'"
          (toggled)="touch.setTouchReturn($event ? 'newline' : 'send')"
        >
          A telephone&apos;s keyboard keeps no Shift key handy, so while this is ticked (the default) Return begins a fresh line in chat mode and the Send button dispatches the message. Untick it and Return sends at once, as on a desk-bound typewriter. Keyboards with a mouse or trackpad are unaffected. Saved in this browser only.
        </qt-settings-toggle-row>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class CompositionModeCard extends ChatSettingsCard {
  protected readonly touch = inject(TouchReturnSetting);
  protected readonly fallback = DEFAULT_COMPOSITION_MODE_DEFAULT;
}
