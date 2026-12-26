import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterPhotoSavedResponse } from '@/lib/api/contract/responses/characters';
import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { downloadFetchedFile } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import type { Character, CharacterGalleryLink, ImageData } from '@/lib/library/pictures';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectCharactersList } from '../../data/characters-list';
import { DialogFocus } from '../../ui/dialog-focus';
import { ShareService } from '../../ui/share';
import { ToastService } from '../../ui/toast.service';
import { DeletedImagePlaceholder } from './deleted-image-placeholder';
import { ImageAlbumsPanel } from './image-albums-panel';
import { ImageDetailControls } from './image-detail-controls';
import { imageNavigation } from './image-navigation';
import { StoredFileDelete } from './stored-file-delete';
import { UncensoredBadge } from './uncensored-badge';
import { KeepsViewerOpen, WindowLayer } from './window-layer';

const NO_CHARACTERS: Character[] = [];

/** `set` with `id` added or taken away. */
function withMember(set: ReadonlySet<string>, id: string, member: boolean): ReadonlySet<string> {
  const next = new Set(set);
  if (member) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * A stored picture, large, with what can be done with it: download, copy,
 * share, keep in one's own gallery, save to or take out of a character's photo
 * album, and set as a character's avatar.
 *
 * The viewer stays while `previous` and `next` change `image`: a picture that
 * did not load is remembered by its own id (#300), and an album lookup for a
 * picture paged away from is dropped. A lookup still running when an album
 * write is answered may have read the albums before it, so it is asked again
 * (#1051).
 */
@Component({
  selector: 'qt-image-detail-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeletedImagePlaceholder, DialogFocus, ImageAlbumsPanel, ImageDetailControls, KeepsViewerOpen, UncensoredBadge, WindowLayer],
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <div
        class="fixed inset-0 z-[60] flex items-center justify-center qt-bg-overlay backdrop-blur-sm p-4"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="'Image viewer: ' + image().filename"
        tabindex="-1"
        qtDialogFocus
        qtWindowLayer
        (dismissed)="closed.emit()"
      >
        <qt-image-detail-controls
          [hasPrevious]="hasPrevious()"
          [hasNext]="hasNext()"
          [shareable]="share.canShareFile(image().filename, image().mimeType)"
          [saving]="savingToGallery()"
          (previous)="previous.emit()"
          (next)="next.emit()"
          (download)="download()"
          (copy)="copy()"
          (share)="shareImage($event)"
          (save)="saveToGallery()"
          (closed)="closed.emit()"
        />

        <div class="relative max-w-[90vw] max-h-[90vh] flex flex-col items-center justify-center gap-4" qtKeepsViewerOpen>
          @if (missing()) {
            <qt-deleted-image-placeholder [imageId]="image().id" [filename]="image().filename" [src]="src()" [width]="600" [height]="400" (cleanedUp)="closed.emit()" (retried)="missingImageId.set(null)" />
          } @else {
            <img
              [src]="src()"
              [alt]="image().filename"
              class="max-w-full max-h-[70vh] w-auto h-auto object-contain"
              (error)="missingImageId.set(image().id)"
            />
            @if (image().generationModeration; as moderation) {
              <div class="mt-2 flex justify-center"><qt-uncensored-badge [moderation]="moderation" /></div>
            }
            <qt-image-albums-panel
              [imageId]="linkId()"
              [characters]="characters()"
              [loading]="charactersQuery.isLoading() || loadingLinks()"
              [links]="links()"
              [busyWith]="busyWith()"
              [settingAvatar]="settingAvatar()"
              (added)="addToAlbum($event)"
              (removed)="removeFromAlbum($event)"
              (avatarChosen)="setAsAvatar($event)"
            />
          }
        </div>

        <div class="absolute bottom-4 left-1/2 -translate-x-1/2 qt-text-overlay-muted text-sm qt-bg-overlay-caption px-3 py-1 rounded">{{ image().filename }}</div>
      </div>
    }
  `,
})
export class ImageDetailModal {
  readonly open = input(true);
  readonly image = input.required<ImageData>();
  readonly hasPrevious = input(false);
  readonly hasNext = input(false);

  readonly closed = output<void>();
  readonly previous = output<void>();
  readonly next = output<void>();
  /** The picture became a character's avatar. */
  readonly avatarSet = output<void>();

  protected readonly share = inject(ShareService);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly deletes = inject(StoredFileDelete);

  protected readonly charactersQuery = injectCharactersList<Character>(undefined, () => ({ enabled: this.open() }));
  protected readonly characters = computed(() => this.charactersQuery.data() ?? NO_CHARACTERS);

  protected readonly links = signal<readonly CharacterGalleryLink[]>([]);
  protected readonly loadingLinks = signal(true);
  protected readonly busyWith = signal<ReadonlySet<string>>(new Set());
  protected readonly settingAvatar = signal<ReadonlySet<string>>(new Set());
  protected readonly savingToGallery = signal(false);
  protected readonly missingImageId = signal<string | null>(null);

  protected readonly missing = computed(() => this.missingImageId() === this.image().id);
  protected readonly src = computed(() => {
    const path = this.image().url || this.image().filepath;
    return path.startsWith('/') ? path : `/${path}`;
  });
  /** The picture as a stored file: its link id where the viewer was given one, else its id (#260). */
  protected readonly linkId = computed(() => this.image().linkId ?? this.image().id);

  /** The album lookup now running, if any: only its answer may reach `links`. */
  private albumLookup: symbol | null = null;

  constructor() {
    effect((onCleanup) => {
      if (!this.open()) return;
      const imageId = this.linkId();
      onCleanup(() => {
        this.albumLookup = null;
      });
      this.links.set([]);
      this.lookUpAlbums(imageId);
    });

    imageNavigation({
      open: this.open,
      onClose: () => this.closed.emit(),
      onPrevious: () => this.previous.emit(),
      hasPrevious: this.hasPrevious,
      onNext: () => this.next.emit(),
      hasNext: this.hasNext,
    });
  }

  /** Asks which albums hold the picture, in place of any lookup still running. */
  private lookUpAlbums(imageId: string): void {
    const lookup = Symbol(imageId);
    this.albumLookup = lookup;
    this.loadingLinks.set(true);
    apiFetch<{ data?: { characterGalleryLinks?: CharacterGalleryLink[] } }>(`/api/v1/images/${imageId}`)
      .then(
        (answer) => {
          if (this.albumLookup === lookup) this.links.set(answer.data?.characterGalleryLinks ?? []);
        },
        (error: unknown) => {
          if (this.albumLookup === lookup) console.warn('Image album lookup failed', { imageId, error: getErrorMessage(error) });
        },
      )
      .finally(() => {
        if (this.albumLookup !== lookup) return;
        this.albumLookup = null;
        this.loadingLinks.set(false);
      });
  }

  /**
   * After an album write for `imageId`: a lookup sent before the answer may hold
   * the list from before the write, so it is asked again. With none running,
   * `links` already has the change and nothing is sent.
   */
  private refreshRunningLookup(imageId: string): void {
    if (this.albumLookup && this.linkId() === imageId) this.lookUpAlbums(imageId);
  }

  protected async addToAlbum(characterId: string): Promise<void> {
    const imageId = this.linkId();
    this.busyWith.update((set) => withMember(set, characterId, true));
    try {
      const saved = await apiFetch<CharacterPhotoSavedResponse>(`/api/v1/characters/${characterId}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkId: imageId }),
      });
      const name = this.characters().find((character) => character.id === characterId)?.name;
      // The viewer may have been paged on meanwhile: the copy belongs to the picture that was
      // saved, never to the one now shown (#883).
      if (this.linkId() === imageId) {
        // A lookup answered first may already list the new copy.
        this.links.update((links) => [
          ...links.filter((link) => link.characterId !== characterId),
          { characterId, characterName: name ?? 'Character', linkId: saved.linkId },
        ]);
        this.refreshRunningLookup(imageId);
      }
      this.toasts.success(`Saved to ${name ?? 'character'}'s photo album`);
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to save to photo album');
      console.error('Save to character gallery failed', { characterId, error: message });
      this.toasts.error(message);
    } finally {
      this.busyWith.update((set) => withMember(set, characterId, false));
    }
  }

  protected async removeFromAlbum(characterId: string): Promise<void> {
    const link = this.links().find((candidate) => candidate.characterId === characterId);
    if (!link) return;
    const imageId = this.linkId();
    this.busyWith.update((set) => withMember(set, characterId, true));
    try {
      // A photo that is still the portrait (or is in use elsewhere) is listed
      // in a confirmation before it goes.
      const outcome = await this.deletes.request(`/api/v1/characters/${characterId}/photos/${link.linkId}`, this.image().filename);
      if (outcome === 'kept') return;
      // By link, not by character: the picture shown by now may be in the same album (#883).
      this.links.update((links) => links.filter((candidate) => candidate.linkId !== link.linkId));
      this.refreshRunningLookup(imageId);
      this.toasts.success(`Removed from ${link.characterName}'s photo album`);
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to remove from photo album');
      console.error('Remove from character gallery failed', { characterId, error: message });
      this.toasts.error(message);
    } finally {
      this.busyWith.update((set) => withMember(set, characterId, false));
    }
  }

  protected async setAsAvatar(characterId: string): Promise<void> {
    this.settingAvatar.update((set) => withMember(set, characterId, true));
    try {
      await apiFetch(`/api/v1/characters/${characterId}?action=avatar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageId: this.linkId() }),
      });
      this.toasts.success('Set as avatar for character');
      this.avatarSet.emit();
      // The mark is read from the character list; the button waits for it.
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.lists });
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to set avatar');
      console.error('Set avatar failed', { characterId, error: message });
      this.toasts.error(message);
    } finally {
      this.settingAvatar.update((set) => withMember(set, characterId, false));
    }
  }

  protected async download(): Promise<void> {
    try {
      await downloadFetchedFile(this.src(), this.image().filename);
    } catch (error) {
      console.error('Failed to download image', { imageId: this.image().id, error: getErrorMessage(error) });
    }
  }

  protected async copy(): Promise<void> {
    try {
      await copyImageToClipboard(this.src());
      this.toasts.success('Image copied to clipboard');
    } catch (error) {
      console.error('Failed to copy image to clipboard', { imageId: this.image().id, error: getErrorMessage(error) });
      this.toasts.error('Failed to copy image to clipboard');
    }
  }

  protected shareImage(button: Element): void {
    void this.share.shareFile({ url: this.src(), filename: this.image().filename, mimeType: this.image().mimeType }, button);
  }

  protected async saveToGallery(): Promise<void> {
    this.savingToGallery.set(true);
    try {
      await apiFetch('/api/v1/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkId: this.linkId() }),
      });
      this.toasts.success('Saved to your gallery');
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to save to gallery');
      console.error('Save to gallery failed', { imageId: this.image().id, error: message });
      this.toasts.error(message);
    } finally {
      this.savingToGallery.set(false);
    }
  }
}
