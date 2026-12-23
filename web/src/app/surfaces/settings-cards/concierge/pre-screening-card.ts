import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { draftOf } from '../../../data/draft';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { SettingsToggleRow } from '../shared/settings-toggle-row';
import { ConciergeCard } from './concierge-card';

/**
 * The Pre-screening card: the optional classifier, before a message or an image
 * prompt is sent and over chats' summaries in the background. All of it is off in
 * a new instance; the Concierge acts on refusals, not guesses. The port of
 * `PreScreeningCard` (`components/settings/concierge-settings/`).
 */
@Component({
  selector: 'qt-pre-screening-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, SettingsToggleRow, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings failure="Failed to load the Concierge's settings">
      <ng-template qtChatSettingsLoaded>
        <div class="space-y-6">
          <qt-settings-toggle-row
            heading="Pre-screen before sending"
            [checked]="screen().enabled"
            [disabled]="saving()"
            (toggled)="edits.concierge({ preScreen: { enabled: $event } })"
          >
            Classify messages and image prompts before they are sent, and route anything flagged on a Moderated chat to the uncensored desk without waiting for a refusal. Costs a classification call per item.
          </qt-settings-toggle-row>

          <div class="space-y-3">
            <div class="qt-text-label">What to scan</div>
            <qt-settings-toggle-row
              heading="Text chat messages"
              [checked]="screen().scanTextChat"
              [disabled]="saving() || !screen().enabled"
              (toggled)="edits.concierge({ preScreen: { scanTextChat: $event } })"
            >
              Classify your messages before they are sent to the LLM.
            </qt-settings-toggle-row>
            <qt-settings-toggle-row
              heading="Image prompts"
              [checked]="screen().scanImagePrompts"
              [disabled]="saving() || !screen().enabled"
              (toggled)="edits.concierge({ preScreen: { scanImagePrompts: $event } })"
            >
              Classify image generation prompts before expansion.
            </qt-settings-toggle-row>
            <qt-settings-toggle-row
              heading="Image generation"
              [checked]="screen().scanImageGeneration"
              [disabled]="saving() || !screen().enabled"
              (toggled)="edits.concierge({ preScreen: { scanImageGeneration: $event } })"
            >
              Classify the expanded prompt before it is sent to the image generator.
            </qt-settings-toggle-row>
          </div>

          <qt-settings-toggle-row
            heading="Read each chat's summary in the background and switch it when it looks dangerous"
            [checked]="screen().summaryClassification"
            [disabled]="saving()"
            (toggled)="edits.concierge({ preScreen: { summaryClassification: $event } })"
          >
            Every ten minutes the Concierge reads the summaries of Moderated chats and moves any that read as dangerous to Unmoderated, with an announcement. Locked chats are never moved.
          </qt-settings-toggle-row>

          <!-- Neither field is rested while a save is under way, which would drop its focus and the next character (#250). -->
          <div class="space-y-2">
            <label for="concierge-threshold" class="block qt-text-label">
              Detection threshold ({{ threshold.value().toFixed(1) }})
            </label>
            <input
              id="concierge-threshold"
              type="range"
              min="0.1"
              max="1.0"
              step="0.1"
              class="qt-range w-full max-w-xs"
              [qtValue]="threshold.value()"
              (qtValueChange)="threshold.set(+$event)"
              (pointerup)="commitThreshold()"
              (keyup)="commitThreshold()"
              (blur)="commitThreshold()"
            />
            <p class="qt-text-small">
              Lower values flag more content; higher values flag only strongly dangerous content.
            </p>
          </div>

          <div class="space-y-2">
            <label for="concierge-custom-classification-prompt" class="block qt-text-label">
              Custom classification prompt (optional)
            </label>
            <textarea
              id="concierge-custom-classification-prompt"
              rows="3"
              class="qt-textarea"
              placeholder="Additional instructions for the content classifier..."
              [qtValue]="prompt.value()"
              (qtValueChange)="prompt.set($event)"
              (blur)="commitPrompt()"
            ></textarea>
            <p class="qt-text-small">
              Appended to the classification prompt. Use it to adjust sensitivity for your use case.
            </p>
          </div>

          <div class="qt-alert-info">
            <ul class="qt-text-small space-y-1 list-disc list-inside"><li>With an OpenAI connection profile, classification uses the free OpenAI moderation endpoint.</li><li>Otherwise it falls back to your cheap LLM, at a small cost per item.</li><li>Classification is fail-safe: an error never blocks a message.</li></ul>
          </div>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class PreScreeningCard extends ConciergeCard {
  protected readonly screen = computed(() => this.concierge().preScreen);
  private readonly savedPrompt = computed(() => this.screen().customClassificationPrompt || '');
  /** Each is drafted here and saved when it is let go, never per step or keystroke. */
  protected readonly threshold = draftOf(() => this.screen().threshold);
  protected readonly prompt = draftOf(() => this.savedPrompt());

  protected commitThreshold(): void {
    const threshold = this.threshold.value();
    if (threshold !== this.screen().threshold) void this.edits.concierge({ preScreen: { threshold } });
  }

  protected commitPrompt(): void {
    const prompt = this.prompt.value();
    if (prompt !== this.savedPrompt()) {
      void this.edits.concierge({ preScreen: { customClassificationPrompt: prompt || null } });
    }
  }
}
