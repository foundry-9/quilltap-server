import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_THINKING_DISPLAY_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';

/**
 * The Thinking / Reasoning card: whether a new chat shows a reasoning model's
 * working. Display only; the reasoning is kept either way and never sent back to
 * a model. The port of `ThinkingDisplaySettings`.
 */
@Component({
  selector: 'qt-thinking-display-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let visible = settings.thinkingDisplay?.defaultVisible ?? fallback.defaultVisible ?? true;
        <qt-settings-card title="Thinking / Reasoning" subtitle="Whether new chats show reasoning models' chain-of-thought">
          <div class="space-y-3">
            <qt-boxed-toggle
              label="Show thinking by default"
              [checked]="visible"
              [disabled]="saving()"
              (toggled)="edits.merge('thinkingDisplay', { defaultVisible: $event })"
            >
              New chats reveal a thinking model&apos;s reasoning in the bubble. Reasoning is always captured and stored either way — this only governs whether it is shown, and it is never sent back to any model.
            </qt-boxed-toggle>

            <qt-boxed-toggle
              label="Start collapsed"
              [checked]="settings.thinkingDisplay?.defaultCollapsed ?? fallback.defaultCollapsed ?? true"
              [disabled]="saving()"
              [inapplicable]="!visible"
              (toggled)="edits.merge('thinkingDisplay', { defaultCollapsed: $event })"
            >
              When thinking is shown, the block begins folded away — one click expands it. Turn this off to show the full reasoning unfurled.
            </qt-boxed-toggle>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class ThinkingDisplayCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_THINKING_DISPLAY_SETTINGS;
}
