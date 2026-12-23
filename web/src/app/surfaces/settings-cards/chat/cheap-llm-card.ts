import { ChangeDetectionStrategy, Component } from '@angular/core';

import { type CheapLLMStrategy } from '@/lib/schemas/settings.types';

import { ProfileOption } from '../../../ui/profile-option';
import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

const STRATEGIES: readonly { value: CheapLLMStrategy; label: string; description: string }[] = [
  { value: 'USER_DEFINED', label: 'User Defined', description: 'Use the profile you select below' },
  {
    value: 'PROVIDER_CHEAPEST',
    label: 'Provider Cheapest',
    description: 'Automatically use the cheapest model from current provider',
  },
  { value: 'LOCAL_FIRST', label: 'Local First', description: 'Prefer local/Ollama models if available' },
];

/**
 * The Cheap LLM card: which model does the background work. The port of
 * `CheapLLMSettings`.
 */
@Component({
  selector: 'qt-cheap-llm-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, ProfileOption, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let cheap = settings.cheapLLMSettings;
        <qt-settings-card
          title="Cheap LLM Settings"
          subtitle="Configure which LLM to use for background tasks like memory extraction and summarization"
        >
          <div class="space-y-4">
            <div>
              <span class="block qt-text-label mb-2" [id]="id + '-strategy'">Strategy</span>
              <div class="space-y-2" role="radiogroup" [attr.aria-labelledby]="id + '-strategy'">
                @for (strategy of strategies; track strategy.value) {
                  <label
                    class="flex items-start gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
                  >
                    <input
                      type="radio"
                      name="cheapLLMStrategy"
                      class="mt-1"
                      [value]="strategy.value"
                      [qtChecked]="cheap.strategy === strategy.value"
                      [disabled]="saving()"
                      (qtCheckedChange)="edits.merge('cheapLLMSettings', { strategy: strategy.value })"
                    />
                    <div class="flex-1">
                      <div class="font-medium text-sm">{{ strategy.label }}</div>
                      <div class="qt-text-xs">{{ strategy.description }}</div>
                    </div>
                  </label>
                }
              </div>
            </div>

            @if (cheap.strategy === 'USER_DEFINED') {
              <div>
                <label class="block qt-text-label mb-2" [attr.for]="id + '-user'">Select Cheap LLM Profile</label>
                <select
                  class="qt-select"
                  [id]="id + '-user'"
                  [qtValue]="cheap.userDefinedProfileId || ''"
                  [disabled]="saving() || loadingProfiles()"
                  (qtValueChange)="edits.merge('cheapLLMSettings', { userDefinedProfileId: $event || null })"
                >
                  <option value="">Select a profile...</option>
                  @for (profile of connectionProfiles(); track profile.id) {
                    <option qtProfileOption [profile]="profile"></option>
                  }
                </select>
                @if (connectionProfiles().length === 0 && !loadingProfiles()) {
                  <p class="mt-1 qt-text-xs qt-text-warning">
                    No connection profiles found. Create one in the Connection Profiles tab first.
                  </p>
                }
              </div>
            }

            <div>
              <label class="block qt-text-label mb-2" [attr.for]="id + '-default'">Global Default Cheap LLM (Optional Override)</label>
              <p class="qt-text-xs mb-2">If set, this profile will always be used regardless of strategy</p>
              <select
                class="qt-select"
                [id]="id + '-default'"
                [qtValue]="cheap.defaultCheapProfileId || ''"
                [disabled]="saving() || loadingProfiles()"
                (qtValueChange)="edits.merge('cheapLLMSettings', { defaultCheapProfileId: $event || null })"
              >
                <option value="">Not set</option>
                @for (profile of connectionProfiles(); track profile.id) {
                  <option qtProfileOption [profile]="profile"></option>
                }
              </select>
            </div>

            <!-- The Green Room's own model for opening outfits -->
            <div>
              <label class="block qt-text-label mb-2" [attr.for]="id + '-green-room'">Green Room Wardrobe Model (Optional)</label>
              <p class="qt-text-xs mb-2" [id]="id + '-green-room-hint'">
                Who chooses an opening outfit when a character is left to dress themselves. Choosing well is a matter of taste, and a cheap model often lacks it — any profile may serve here. Left unset, the cheap LLM chooses.
              </p>
              <select
                class="qt-select"
                [id]="id + '-green-room'"
                [attr.aria-describedby]="id + '-green-room-hint'"
                [qtValue]="cheap.outfitSelectionProfileId || ''"
                [disabled]="saving() || loadingProfiles()"
                (qtValueChange)="edits.merge('cheapLLMSettings', { outfitSelectionProfileId: $event || null })"
              >
                <option value="">Use the cheap LLM</option>
                @for (profile of connectionProfiles(); track profile.id) {
                  <option qtProfileOption [profile]="profile"></option>
                }
              </select>
            </div>

            <label
              class="flex items-center gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
            >
              <input
                type="checkbox"
                class="qt-checkbox"
                [qtChecked]="cheap.fallbackToLocal ?? true"
                [disabled]="saving()"
                (qtCheckedChange)="edits.merge('cheapLLMSettings', { fallbackToLocal: $event })"
              />
              <div class="flex-1">
                <div class="font-medium text-sm">Fallback to Local</div>
                <div class="qt-text-xs">
                  Should a local Ollama or llama.cpp engine be up and answering, hand it the background chores ahead of the provider&apos;s cheapest model
                </div>
              </div>
            </label>

            <label
              class="flex items-center gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
            >
              <input
                type="checkbox"
                class="qt-checkbox"
                [qtChecked]="cheap.allowCheapFallback ?? false"
                [disabled]="saving()"
                (qtCheckedChange)="edits.merge('cheapLLMSettings', { allowCheapFallback: $event })"
              />
              <div class="flex-1">
                <div class="font-medium text-sm">Allow a Similar-Tier Stand-In</div>
                <div class="qt-text-xs">
                  When the cheap route fails and no connection profile stands behind it — a local model, or a route assembled on the spot — permit one understudy to be drafted from your inexpensive connections. Routes that <em>do</em> have a profile take their understudy from that profile&rsquo;s own Fallback section instead.
                </div>
              </div>
            </label>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class CheapLlmCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly strategies = STRATEGIES;
}
