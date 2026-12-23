import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { avatarRollsView, characterAlbumView } from '@/lib/library/views';

import { anchorReveal } from '../../ui/anchor-reveal';
import { Icon } from '../../ui/icon';
import { LibraryBrowser } from './library-browser';
import { injectLibrarySource } from './library-source';
import { WardrobeImagesSection } from './wardrobe-images-section';

/**
 * A character's pictures on the character page (the Photos card): the Photo
 * Album and the Avatar Rolls, each a Library view, and the wardrobe items'
 * pictures under them. The port of `EmbeddedPhotoGallery`
 * (`components/images/embedded-gallery/EmbeddedPhotoGallery.tsx`).
 *
 * All three start collapsed; `revealAnchor` names the anchor whose navigation
 * opens the album. The rolls are absent until the avatar cache has drawn
 * something for the character.
 *
 * @example
 * <qt-embedded-photo-gallery [characterId]="id()" [entityName]="name()" revealAnchor="photos" (avatarChanged)="reread()" (refreshed)="reread()" />
 */
@Component({
  selector: 'qt-embedded-photo-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, LibraryBrowser, WardrobeImagesSection],
  host: { class: 'block' },
  template: `
    <button type="button" class="flex w-full items-center gap-2 text-left" [attr.aria-expanded]="albumExpanded()" (click)="albumExpanded.set(!albumExpanded())">
      <qt-icon [name]="albumExpanded() ? 'chevron-down' : 'chevron-right'" class="w-4 h-4 qt-text-secondary" />
      <span class="qt-text-label">Photo Album</span>
      <span class="qt-text-label-xs">{{ albumCount() }}</span>
    </button>
    @if (albumExpanded()) {
      <div class="mt-4"><qt-library-browser [view]="albumView()" (avatarChanged)="onAvatarChanged()" /></div>
    }

    @if (rolls.listingLoading() || rolls.entries().length > 0) {
      <section class="mt-8 border-t qt-border-default pt-6">
        <button type="button" class="flex w-full items-center gap-2 text-left" [attr.aria-expanded]="rollsExpanded()" (click)="rollsExpanded.set(!rollsExpanded())">
          <qt-icon [name]="rollsExpanded() ? 'chevron-down' : 'chevron-right'" class="w-4 h-4 qt-text-secondary" />
          <span class="qt-text-label">Avatar Rolls</span>
          <span class="qt-text-label-xs">{{ rollCount() }}</span>
        </button>
        <p class="qt-text-label-xs mt-1 ml-6">
          Portraits the house has already developed for {{ entityName() }} — one plate per configuration of outfit, provider and model, kept so the same sitting need never be paid for twice. Keep one in the album, hang it as the portrait, take a copy away, or discard it and let the next sitting be drawn afresh.
        </p>
        @if (rollsExpanded()) {
          <div class="mt-4"><qt-library-browser [view]="rollsView()" (avatarChanged)="onAvatarChanged()" /></div>
        }
      </section>
    }

    <qt-wardrobe-images-section [characterId]="characterId()" [entityName]="entityName()" (refreshed)="refreshed.emit()" />
  `,
})
export class EmbeddedPhotoGallery {
  readonly characterId = input.required<string>();
  readonly entityName = input.required<string>();
  /** An anchor id whose navigation (`revealAnchor`) opens the album. */
  readonly revealAnchor = input<string>();

  /** A picture here became the character's avatar. */
  readonly avatarChanged = output<void>();
  /** Something here changed the character: read it again. */
  readonly refreshed = output<void>();

  protected readonly albumExpanded = signal(false);
  protected readonly rollsExpanded = signal(false);
  protected readonly albumView = computed(() => characterAlbumView(this.characterId()));
  protected readonly rollsView = computed(() => avatarRollsView(this.characterId()));
  // The counts the collapsed headers show; the browsers read the same queries.
  private readonly album = injectLibrarySource(this.albumView);
  protected readonly rolls = injectLibrarySource(this.rollsView);
  protected readonly albumCount = computed(() => {
    const count = this.album.entries().length;
    return `${count} photo${count === 1 ? '' : 's'}`;
  });
  protected readonly rollCount = computed(() => {
    if (this.rolls.listingLoading()) return '…';
    const count = this.rolls.entries().length;
    return `${count} plate${count === 1 ? '' : 's'}`;
  });

  constructor() {
    anchorReveal(this.revealAnchor, () => this.albumExpanded.set(true));
  }

  protected onAvatarChanged(): void {
    this.avatarChanged.emit();
    this.refreshed.emit();
  }
}
