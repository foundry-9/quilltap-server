import { ChangeDetectionStrategy, Component } from '@angular/core';

import { AUTOMATION_OPTIONS, DEFAULT_AUTO_DETECT_RNG, DEFAULT_CUSTOM_TOOLS, DEFAULT_CUSTOM_TOOL_INTERVENTION, DEFAULT_CUSTOM_TOOL_TRIGGERS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';

/**
 * The Automation card: dice read out of what is typed, custom tools run by their
 * trigger phrases, and rolls held for the operator. The two that need Custom
 * Tools are dead while it is off. The port of `AutomationSettings`.
 */
@Component({
  selector: 'qt-automation-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card title="Automation" subtitle="Configure automatic behavior in chats">
          <div class="space-y-3">
            @for (option of options; track option.key) {
              <qt-boxed-toggle
                [label]="option.label"
                [checked]="settings[option.key] ?? fallbacks[option.key]"
                [disabled]="saving()"
                [inapplicable]="option.key !== 'autoDetectRng' && !(settings.customTools ?? customToolsFallback)"
                (toggled)="edits.set(option.key, $event)"
              >{{ option.description }}</qt-boxed-toggle>
            }
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AutomationCard extends ChatSettingsCard {
  protected readonly options = AUTOMATION_OPTIONS;
  protected readonly customToolsFallback = DEFAULT_CUSTOM_TOOLS;
  protected readonly fallbacks = {
    autoDetectRng: DEFAULT_AUTO_DETECT_RNG,
    customToolTriggers: DEFAULT_CUSTOM_TOOL_TRIGGERS,
    customToolIntervention: DEFAULT_CUSTOM_TOOL_INTERVENTION,
  };
}
