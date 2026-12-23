import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_AGENT_MODE_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

const MAX_TURNS_OPTIONS = [
  { value: 5, label: '5 turns' },
  { value: 10, label: '10 turns (default)' },
  { value: 15, label: '15 turns' },
  { value: 20, label: '20 turns' },
  { value: 25, label: '25 turns' },
  { value: 30, label: '30 turns' },
  { value: 40, label: '40 turns' },
  { value: 50, label: '50 turns (maximum)' },
];

/**
 * The Agent Mode card. The port of `AgentModeSettings`.
 */
@Component({
  selector: 'qt-agent-mode-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let agent = settings.agentModeSettings ?? fallback;
        <qt-settings-card title="Agent Mode" subtitle="Configure iterative tool use with self-correction">
          <div class="space-y-6">
            <qt-boxed-toggle
              label="Enable Agent Mode by Default"
              labelClass="font-medium qt-text"
              textClass="qt-text-small mt-1"
              [checked]="agent.defaultEnabled"
              [disabled]="saving()"
              (toggled)="edits.merge('agentModeSettings', { defaultEnabled: $event })"
            >
              When enabled, new chats will use agent mode, allowing the AI to iteratively use tools, verify results, and self-correct before delivering a final response.
            </qt-boxed-toggle>

            <div class="space-y-2">
              <label class="block font-medium qt-text" [attr.for]="id">Maximum Agent Turns</label>
              <p class="qt-text-small">
                The maximum number of tool iterations before the AI must deliver its final response. Higher values allow more thorough exploration but may increase response time and cost.
              </p>
              <select
                class="qt-select max-w-xs"
                [id]="id"
                [qtValue]="agent.maxTurns"
                [disabled]="saving()"
                (qtValueChange)="edits.merge('agentModeSettings', { maxTurns: +$event })"
              >
                @for (option of turns; track option.value) {
                  <option [value]="option.value">{{ option.label }}</option>
                }
              </select>
            </div>

            <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/50">
              <h4 class="font-medium qt-text mb-2">How Agent Mode Works</h4><ul class="qt-text-small space-y-1 list-disc list-inside"><li>The AI uses tools iteratively to gather information and verify results</li><li>Each tool use counts as one &quot;turn&quot; toward the maximum</li><li>When ready, the AI calls <code class="qt-bg-muted px-1 rounded">submit_final_response</code> to deliver its answer</li><li>If the turn limit is reached, the AI is prompted to submit its best answer</li><li>Agent mode can be enabled/disabled per-character, per-project, or per-chat</li></ul>
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class AgentModeCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly turns = MAX_TURNS_OPTIONS;
  protected readonly fallback = DEFAULT_AGENT_MODE_SETTINGS;
}
