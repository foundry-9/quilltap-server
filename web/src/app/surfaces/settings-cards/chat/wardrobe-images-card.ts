import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { pickProfile } from '@/lib/profiles/pick';
import { wardrobeImageProfileLabel } from '@/lib/ui/settings/card-fields';
import { DEFAULT_WARDROBE_IMAGE_SETTINGS } from '@/lib/ui/settings/chat-settings-options';

import { SettingsCard } from '../../../ui/settings-card';
import { BoxedToggle } from '../shared/boxed-toggle';
import { ChatSettingsCard, WITH_CHAT_SETTINGS } from '../shared/chat-settings-card';
import { CONTROLLED } from '../shared/controlled';

/**
 * The Wardrobe Images card: which image profile draws garments and outfits, and
 * whether the wardrobe tools may commission a picture. No choice means the
 * default image profile, which the server resolves. The port of
 * `WardrobeImageSettings`.
 */
@Component({
  selector: 'qt-wardrobe-images-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BoxedToggle, CONTROLLED, SettingsCard, WITH_CHAT_SETTINGS],
  host: { class: 'block' },
  template: `
    <qt-with-chat-settings>
      <ng-template qtChatSettingsLoaded let-settings>
        @let wardrobe = settings.wardrobeImageSettings ?? fallback;
        <qt-settings-card title="Wardrobe Images" subtitle="Pictures of every garment and outfit">
          <div class="space-y-6">
            <qt-boxed-toggle
              label="Portraits from the Wardrobe Tools"
              labelClass="font-medium qt-text"
              textClass="qt-text-small mt-1"
              [checked]="wardrobe.generateFromTools ?? false"
              [disabled]="saving()"
              (toggled)="edits.merge('wardrobeImageSettings', { generateFromTools: $event })"
            >
              When a character runs up a new garment with the wardrobe tools, or alters one&apos;s look, send it round to the artist for a portrait. Each sitting is a paid commission, which is why the door stays shut until you open it.
            </qt-boxed-toggle>

            <div class="space-y-2">
              <label for="wardrobe-image-profile" class="block font-medium qt-text">Wardrobe Artist</label>
              <p class="qt-text-small">
                Which artist draws the garments. Pick a desk that will not balk at the odd corset; the Concierge&apos;s uncensored desk stands in if it does.
              </p>
              <select
                id="wardrobe-image-profile"
                class="qt-select w-full max-w-md disabled:opacity-50"
                [qtValue]="wardrobe.imageProfileId ?? ''"
                [disabled]="saving() || loadingProfiles()"
                (qtValueChange)="edits.merge('wardrobeImageSettings', { imageProfileId: $event || null })"
              >
                <option value="">{{ defaultLabel() }}</option>
                @for (profile of imageProfiles(); track profile.id) {
                  <option [value]="profile.id">{{ labelOf(profile) }}</option>
                }
              </select>
              @if (imageProfiles().length === 0 && !loadingProfiles()) {
                <p class="qt-text-small qt-text-warning">
                  The studio stands empty: no image profiles have been engaged. Commission one in Image Profiles above before any garment can sit for its portrait.
                </p>
              }
            </div>
          </div>
        </qt-settings-card>
      </ng-template>
    </qt-with-chat-settings>
  `,
})
export class WardrobeImagesCard extends ChatSettingsCard {
  protected readonly fallback = DEFAULT_WARDROBE_IMAGE_SETTINGS;
  protected readonly labelOf = wardrobeImageProfileLabel;
  protected readonly defaultLabel = computed(() => {
    const profile = pickProfile(this.imageProfiles(), { lastResort: 'none' });
    return profile ? `The default image profile (${profile.name})` : 'The default image profile';
  });
}
