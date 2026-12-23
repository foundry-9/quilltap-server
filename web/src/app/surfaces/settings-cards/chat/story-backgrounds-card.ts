import { ChangeDetectionStrategy, Component } from '@angular/core';

import { DEFAULT_STORY_BACKGROUNDS_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The Story Backgrounds card: whether chats are given painted backdrops, and
 * which image profile paints them. The port of `StoryBackgroundsSettings`.
 */
@Component({
  selector: 'qt-story-backgrounds-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let backgrounds = settings.storyBackgroundsSettings ?? fallback;
        <qt-settings-card title="Story Backgrounds" subtitle="AI-generated background images for your chats">
          <div class="space-y-6">
            <qt-boxed-toggle
              label="Enable Story Backgrounds"
              labelClass="font-medium qt-text"
              textClass="qt-text-small mt-1"
              [checked]="backgrounds.enabled"
              [disabled]="saving()"
              (toggled)="edits.merge('storyBackgroundsSettings', { enabled: $event })"
            >
              Automatically generate atmospheric background images for your chats based on the story content and characters. Backgrounds are generated when the chat title is updated.
            </qt-boxed-toggle>

            <div class="space-y-2">
              <label class="block font-medium qt-text" [attr.for]="id">Image Generation Profile</label>
              <p class="qt-text-small">
                Choose which image generation profile to use for creating story backgrounds. A chat&apos;s own image profile is used first, then its project&apos;s default image profile. If neither is set, this one is used, then your default profile.
              </p>
              <select
                class="w-full max-w-md rounded-lg border qt-border-default qt-bg-card px-3 py-2 qt-text focus:qt-border-primary focus:outline-none focus:ring-1 qt-focus-ring disabled:opacity-50"
                [id]="id"
                [qtValue]="backgrounds.defaultImageProfileId ?? ''"
                [disabled]="saving() || loadingProfiles() || !backgrounds.enabled"
                (qtValueChange)="edits.merge('storyBackgroundsSettings', { defaultImageProfileId: $event || null })"
              >
                <option value="">Use default profile</option>
                @for (profile of imageProfiles(); track profile.id) {
                  <option [value]="profile.id">{{ profile.name }} ({{ profile.provider }} - {{ profile.modelName }})</option>
                }
              </select>
              @if (imageProfiles().length === 0 && !loadingProfiles()) {
                <p class="qt-text-small qt-text-warning">
                  No image profiles configured. Please create an image generation profile in the Profiles settings.
                </p>
              }
            </div>

            <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/50">
              <h4 class="font-medium qt-text mb-2">How Story Backgrounds Work</h4><ul class="qt-text-small space-y-1 list-disc list-inside"><li>Backgrounds are generated automatically when the chat title is updated</li><li>The AI creates atmospheric landscape scenes featuring your characters as small figures</li><li>Scenes are based on the chat title and character descriptions</li><li>Generated images are saved to your file storage and linked to the chat</li><li>Projects can inherit the latest chat background or use their own</li></ul>
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class StoryBackgroundsCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly fallback = DEFAULT_STORY_BACKGROUNDS_SETTINGS;
}
