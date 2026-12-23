import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { settingsCardHref } from '@/lib/settings/hrefs';

import { ProfileOption } from '../../../ui/profile-option';
import { SettingsCard } from '../../../ui/settings-card';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The Image Description card: which profile puts an attached picture into words.
 * The uncensored stand-in for a refusal is the Concierge's vision profile. The
 * port of `ImageDescriptionSettings`.
 */
@Component({
  selector: 'qt-image-description-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, ProfileOption, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        <qt-settings-card
          title="Image Description Profiles"
          subtitle="This profile describes, in text, every image you attach to a chat. A model that cannot see images reads the description in the picture's place, and it is kept with the file for search and the gallery, whatever the chat's own model can do."
        >
          <div class="space-y-4">
            <div>
              <label class="block qt-text-label mb-2" [attr.for]="id">Primary image description profile</label>
              <p class="qt-text-xs mb-2">
                Select a vision-capable profile (like gpt-4o-mini, a Claude Haiku model, or gemini-2.0-flash) to describe images. If not set, the system will automatically use any available vision-capable profile.
              </p>
              <select
                class="qt-select"
                [id]="id"
                [qtValue]="settings.imageDescriptionProfileId || ''"
                [disabled]="saving() || loadingProfiles()"
                (qtValueChange)="edits.set('imageDescriptionProfileId', $event || null)"
              >
                <option value="">Auto-select vision-capable profile</option>
                @for (profile of visionProfiles(); track profile.id) {
                  <option qtProfileOption [profile]="profile"></option>
                }
              </select>
              @if (visionProfiles().length === 0) {
                <p class="mt-1 text-xs qt-text-warning">
                  No vision-capable profiles found. Edit a connection profile and enable &ldquo;Supports image attachments&rdquo;, or create a new one.
                </p>
              }
            </div>

            <p class="qt-text-xs">
              The uncensored fallback, for when this profile refuses to describe an image, now keeps company with the Concierge: see its vision profile under
              <a [href]="deskHref" class="qt-link">The Concierge → The Uncensored Desk</a>.
            </p>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class ImageDescriptionCard extends ChatSettingsCard {
  protected readonly id = fieldId();
  protected readonly deskHref = settingsCardHref('uncensored-desk');
  protected readonly visionProfiles = computed(() =>
    this.connectionProfiles().filter((profile) => profile.supportsImageUpload === true),
  );
}
