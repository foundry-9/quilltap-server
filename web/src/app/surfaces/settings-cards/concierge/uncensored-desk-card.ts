import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { profileLabel, withSelected } from '@/lib/ui/settings/concierge-settings';
import { settingsCardHref } from '@/lib/settings/hrefs';

import { ProfileOption } from '../../../ui/profile-option';
import { WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';
import { ConciergeCard } from './concierge-card';
import { DeskSelect } from './desk-select';

/**
 * The Uncensored Desk card: whom the Concierge asks when the usual providers
 * refuse, and which model writes image prompts for them. Always shown, on duty or
 * off, so an Unmoderated chat can always name its profile. The port of
 * `UncensoredDeskCard` (`components/settings/concierge-settings/`).
 */
@Component({
  selector: 'qt-uncensored-desk-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, DeskSelect, ProfileOption, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings failure="Failed to load the Concierge's settings">
      <ng-template qtChatSettingsLoaded>
        <div class="space-y-6">
          @if (noneCompatible()) {
            <div class="qt-alert-warning">
              <p class="qt-text-small">
                No profile is marked uncensored-compatible yet, so the desk has no one to send for. Tick &ldquo;Uncensored-compatible&rdquo; on a
                <a class="qt-link" [href]="connectionsHref">connection profile</a> or an
                <a class="qt-link" [href]="imagesHref">image profile</a>, both kept under Connections.
              </p>
            </div>
          }

          <qt-desk-select
            selectId="concierge-uncensored-text-profile"
            label="Text profile"
            help="Answers a chat when its provider refuses, and every turn of an Unmoderated chat."
            emptyLabel="Auto-detect (first uncensored-compatible profile)"
            [value]="concierge().uncensoredTextProfileId"
            [profiles]="textProfiles()"
            [compatibleIds]="compatibleIds()"
            [disabled]="saving() || loadingProfiles()"
            (chosen)="edits.concierge({ uncensoredTextProfileId: $event })"
          />

          <qt-desk-select
            selectId="concierge-uncensored-image-profile"
            label="Image profile"
            help="Paints what the usual image provider refuses to."
            emptyLabel="Auto-detect (first uncensored-compatible profile)"
            [value]="concierge().uncensoredImageProfileId"
            [profiles]="imageProfilesOffered()"
            [compatibleIds]="compatibleIds()"
            [disabled]="saving() || loadingProfiles()"
            (chosen)="edits.concierge({ uncensoredImageProfileId: $event })"
          />

          <qt-desk-select
            selectId="concierge-uncensored-vision-profile"
            label="Vision profile"
            help="Describes an attached image when the image-description profile refuses. Must support image attachments. Nobody is sent for unless you name them here."
            emptyLabel="None (a refused description stays refused)"
            [value]="concierge().uncensoredVisionProfileId"
            [profiles]="visionProfiles()"
            [compatibleIds]="compatibleIds()"
            [disabled]="saving() || loadingProfiles()"
            (chosen)="edits.concierge({ uncensoredVisionProfileId: $event })"
          />

          <div class="space-y-1">
            <label for="concierge-image-prompt-profile" class="block qt-text-label">Image prompt crafter</label>
            <select
              id="concierge-image-prompt-profile"
              class="qt-select"
              [qtValue]="concierge().imagePromptProfileId || ''"
              [disabled]="saving() || loadingProfiles()"
              (qtValueChange)="edits.concierge({ imagePromptProfileId: $event || null })"
            >
              <option value="">Use the cheap LLM</option>
              @for (profile of connectionProfiles(); track profile.id) {
                <option qtProfileOption [profile]="profile" [label]="lineOf(profile)"></option>
              }
            </select>
            <p class="qt-text-small">
              Writes the image prompts for the uncensored desk. Any connection profile will do; leave it on the cheap LLM unless that one balks.
            </p>
          </div>

          <div class="qt-alert-info">
            <p class="qt-text-small">
              Want the warning badges but never an uncensored model? Set your chats to Locked, or leave every desk profile on auto-detect and untick &ldquo;Uncensored-compatible&rdquo; on every profile, so there is no one for the Concierge to send for.
            </p>
          </div>
        </div>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class UncensoredDeskCard extends ConciergeCard {
  protected readonly connectionsHref = settingsCardHref('connection-profiles');
  protected readonly imagesHref = settingsCardHref('image-profiles');
  protected readonly lineOf = profileLabel;

  private readonly compatibleText = computed(() => this.connectionProfiles().filter((one) => one.isDangerousCompatible));
  private readonly compatibleImage = computed(() => this.imageProfiles().filter((one) => one.isDangerousCompatible));
  protected readonly compatibleIds = computed(
    () => new Set([...this.compatibleText(), ...this.compatibleImage()].map((profile) => profile.id)),
  );
  protected readonly noneCompatible = computed(() => !this.loadingProfiles() && this.compatibleIds().size === 0);

  protected readonly textProfiles = computed(() =>
    withSelected(this.compatibleText(), this.connectionProfiles(), this.concierge().uncensoredTextProfileId),
  );
  protected readonly imageProfilesOffered = computed(() =>
    withSelected(this.compatibleImage(), this.imageProfiles(), this.concierge().uncensoredImageProfileId),
  );
  protected readonly visionProfiles = computed(() =>
    withSelected(
      this.compatibleText().filter((one) => one.supportsImageUpload === true),
      this.connectionProfiles(),
      this.concierge().uncensoredVisionProfileId,
    ),
  );
}
