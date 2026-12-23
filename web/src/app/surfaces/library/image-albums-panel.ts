import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { Character, CharacterGalleryLink } from '@/lib/library/pictures';
import { compareTitles } from '@/lib/utils/title-sort';

import { mintDialogId } from '../../ui/dialog-focus';

/**
 * Under a picture in the detail viewer: the characters whose photo albums
 * hold it, and a list to save it to another's. The port of `ImageMetadata`
 * (`components/images/image-detail/ImageMetadata.tsx`).
 */
@Component({
  selector: 'qt-image-albums-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-panel qt-bg-overlay-medium backdrop-blur-sm w-full max-w-2xl">
      <div class="flex flex-col gap-4">
        @if (loading()) {
          <p class="qt-text-secondary text-sm">Loading characters...</p>
        } @else {
          @if (holders().length > 0) {
            <div>
              <h3 class="qt-text font-semibold mb-3">In Photo Albums</h3>
              <div class="flex flex-col gap-2">
                @for (character of holders(); track character.id) {
                  <div class="flex items-center gap-2 px-3 py-2 qt-bg-muted/50 rounded">
                    <span class="flex-1 qt-text font-medium text-sm">{{ character.name }}</span>
                    @if (character.defaultImageId === imageId()) {
                      <span class="text-xs qt-bg-success qt-text-on-success px-2 py-0.5 rounded">Avatar</span>
                    } @else {
                      <button
                        type="button"
                        class="qt-button-success qt-button-sm"
                        title="Set as avatar"
                        [disabled]="settingAvatar().has(character.id)"
                        (click)="avatarChosen.emit(character.id)"
                      >{{ settingAvatar().has(character.id) ? '...' : 'Set Avatar' }}</button>
                    }
                    <button
                      type="button"
                      class="w-6 h-6 flex items-center justify-center qt-text-secondary hover:qt-text-destructive hover:qt-bg-destructive/20 rounded transition-colors disabled:opacity-50"
                      title="Remove from photo album"
                      [disabled]="busyWith().has(character.id)"
                      (click)="removed.emit(character.id)"
                    >{{ busyWith().has(character.id) ? '...' : '×' }}</button>
                  </div>
                }
              </div>
            </div>
          }

          @if (others().length > 0) {
            <div>
              <label [attr.for]="selectId" class="block qt-text font-semibold mb-2">Save to photo album</label>
              <select #choice [id]="selectId" class="qt-select w-full" (change)="choose(choice)">
                <option value="" disabled selected>Select a character...</option>
                @for (character of others(); track character.id) {
                  <option [value]="character.id">{{ character.name }}</option>
                }
              </select>
            </div>
          }

          @if (characters().length === 0) {
            <p class="qt-text-secondary text-sm">No characters available.</p>
          }
        }
      </div>
    </div>
  `,
})
export class ImageAlbumsPanel {
  readonly imageId = input.required<string>();
  readonly characters = input.required<readonly Character[]>();
  readonly loading = input(false);
  /** The albums that hold the picture. */
  readonly links = input.required<readonly CharacterGalleryLink[]>();
  /** The characters whose album is being written. */
  readonly busyWith = input.required<ReadonlySet<string>>();
  /** The characters whose avatar is being set. */
  readonly settingAvatar = input.required<ReadonlySet<string>>();

  /** Save the picture to this character's album. */
  readonly added = output<string>();
  /** Take the picture out of this character's album. */
  readonly removed = output<string>();
  /** Make the picture this character's avatar. */
  readonly avatarChosen = output<string>();

  protected readonly selectId = mintDialogId();

  private readonly sorted = computed(() => [...this.characters()].sort((a, b) => compareTitles(a.name, b.name)));
  private readonly holderIds = computed(() => new Set(this.links().map((link) => link.characterId)));
  protected readonly holders = computed(() => this.sorted().filter((character) => this.holderIds().has(character.id)));
  protected readonly others = computed(() => this.sorted().filter((character) => !this.holderIds().has(character.id)));

  /** The list is a menu: it goes back to its prompt once a character is chosen. */
  protected choose(select: HTMLSelectElement): void {
    const characterId = select.value;
    select.value = '';
    if (characterId) this.added.emit(characterId);
  }
}
