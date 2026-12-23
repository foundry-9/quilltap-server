import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import {
  PROJECT_SETTING_SAVES,
  type BackgroundDisplayMode,
  type Project,
  type ProjectSettingSave,
} from '@/lib/projects/project-page';

import { injectImageProfiles } from '../../../data/profiles';
import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { takenChoice } from '../../../ui/taken-choice';
import { AestheticEditorField } from '../../settings-cards/system/aesthetic-editor-field';
import { triStateSetting, triStateValue } from '../tri-state';

interface ImageProfileOption {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

let nextImageGenerationCardId = 0;

/**
 * The pictures of a project's chats: avatars, the image profile, whether the
 * Lantern announces its work, the page's background and the house style. The
 * port of `ImageGenerationCard`
 * (`app/prospero/[id]/components/ImageGenerationCard.tsx`). It spans the
 * grid, since it holds the two aesthetic editors.
 */
@Component({
  selector: 'qt-project-image-generation-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AestheticEditorField, CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      title="Image Generation"
      description="Avatars, image profiles & story backgrounds"
      cardClass="col-span-full"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="image" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <div class="space-y-4">
          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-avatars'" class="qt-label qt-text mb-1">Avatar Generation</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              Auto-generate character avatars when outfits change in new chats.
            </p>
            <select
              #avatars
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-avatars'"
              (change)="chosen.emit(saves.avatarGeneration(triStateSetting(takenChoice(avatars, avatarGeneration()))))"
            >
              <option value="inherit" [selected]="avatarGeneration() === 'inherit'">Not set (off)</option>
              <option value="enabled" [selected]="avatarGeneration() === 'enabled'">Enabled by default</option>
              <option value="disabled" [selected]="avatarGeneration() === 'disabled'">Disabled by default</option>
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-profile'" class="qt-label qt-text mb-1">Default Image Profile</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              Image generation profile for new chats in this project. Overrides both the global default and character
              defaults, and paints the story backgrounds of any chat here that has no profile of its own, ahead of the
              Story Backgrounds card's choice.
            </p>
            <select
              #profile
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-profile'"
              (change)="chosen.emit(saves.defaultImageProfile(takenChoice(profile, profileId()) || null))"
            >
              <option value="" [selected]="profileId() === ''">Inherit from global default</option>
              @for (one of profiles.data(); track one.id) {
                <option [value]="one.id" [selected]="profileId() === one.id">
                  {{ one.name }} ({{ one.provider }} / {{ one.modelName }})
                </option>
              }
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-announce'" class="qt-label qt-text mb-1">Announce Lantern Images to Characters</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              When the Lantern produces a background, an avatar, or any generated picture, post an announcement in the
              chat so every character may behold it on their next turn.
            </p>
            <select
              #announce
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-announce'"
              (change)="
                chosen.emit(saves.alertCharactersOfLanternImages(triStateSetting(takenChoice(announce, announcing()))))
              "
            >
              <option value="inherit" [selected]="announcing() === 'inherit'">Not set (off)</option>
              <option value="enabled" [selected]="announcing() === 'enabled'">Announce to characters</option>
              <option value="disabled" [selected]="announcing() === 'disabled'">Keep silent</option>
            </select>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 [id]="id + '-background'" class="qt-label qt-text mb-1">Story Backgrounds</h4>
            <p class="qt-text-xs qt-text-secondary mb-2">
              Choose how the project background is displayed. Backgrounds are generated from chat titles and characters.
            </p>
            <select
              #background
              class="qt-input w-full max-w-xs"
              [attr.aria-labelledby]="id + '-background'"
              (change)="chooseBackground(takenChoice(background, displayMode()))"
            >
              <option value="theme" [selected]="displayMode() === 'theme'">Use theme background (no image)</option>
              <option value="latest_chat" [selected]="displayMode() === 'latest_chat'">Latest chat background</option>
            </select>
            <p class="qt-text-xs qt-text-secondary mt-2">
              {{
                displayMode() === 'latest_chat'
                  ? 'Shows the most recent background from any chat in this project.'
                  : 'No background image, uses your theme colors.'
              }}
            </p>
          </div>

          <div class="p-3 rounded-lg qt-border qt-bg-surface space-y-6">
            <div>
              <h4 class="qt-label qt-text mb-1">Default Aesthetics</h4>
              <p class="qt-text-xs qt-text-secondary">
                Override the global house style for images in this project. Leave a field empty to inherit the global
                default.
              </p>
            </div>
            <qt-aesthetic-editor-field
              label="Default Image Aesthetic"
              description="Overall look for scenes and backgrounds in this project."
              [url]="aestheticUrl('lantern')"
            />
            <qt-aesthetic-editor-field
              label="Default Character Aesthetic"
              description="How people and outfits are depicted in this project's images."
              [url]="aestheticUrl('aurora')"
            />
          </div>
        </div>
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectImageGenerationCard {
  readonly project = input.required<Project>();
  readonly expanded = input(false);
  readonly toggled = output<void>();
  /** A setting was chosen: save it. */
  readonly chosen = output<ProjectSettingSave>();

  protected readonly id = `qt-project-image-generation-${++nextImageGenerationCardId}`;
  protected readonly saves = PROJECT_SETTING_SAVES;
  protected readonly takenChoice = takenChoice;
  protected readonly triStateSetting = triStateSetting;
  protected readonly profiles = injectImageProfiles<ImageProfileOption>();

  protected readonly avatarGeneration = computed(() => triStateValue(this.project().defaultAvatarGenerationEnabled));
  protected readonly profileId = computed(() => this.project().defaultImageProfileId ?? '');
  protected readonly announcing = computed(() => triStateValue(this.project().defaultAlertCharactersOfLanternImages));
  protected readonly displayMode = computed<BackgroundDisplayMode>(() => this.project().backgroundDisplayMode || 'theme');

  protected aestheticUrl(kind: 'lantern' | 'aurora'): string {
    return `/api/v1/projects/${this.project().id}?action=aesthetic&kind=${kind}`;
  }

  protected chooseBackground(value: string): void {
    this.chosen.emit(PROJECT_SETTING_SAVES.backgroundDisplayMode(value as BackgroundDisplayMode));
  }
}
