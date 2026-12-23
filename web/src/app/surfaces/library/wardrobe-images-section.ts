import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { downloadFetchedFile } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import {
  toWardrobeGalleryImage,
  type ImageData,
  type WardrobeGalleryImage,
  type WardrobeImagesListResponse,
} from '@/lib/library/pictures';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { ImageDetailModal } from './image-detail-modal';
import { UncensoredBadge } from './uncensored-badge';

/**
 * The pictures drawn of the garments a character can reach (their own
 * wardrobe, their groups' and Quilltap General), read-only, each captioned
 * with its item and the wardrobe it hangs in. The port of
 * `WardrobeImagesSection` with its grid (`components/images/embedded-gallery/`).
 * Collapsed at first, and absent when there is nothing to show.
 */
@Component({
  selector: 'qt-wardrobe-images-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ImageDetailModal, UncensoredBadge],
  host: { class: 'contents' },
  template: `
    @if (query.isLoading() || total() > 0) {
      <section class="mt-8 border-t qt-border-default pt-6">
        <button type="button" class="flex w-full items-center gap-2 text-left" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())">
          <qt-icon [name]="expanded() ? 'chevron-down' : 'chevron-right'" class="w-4 h-4 qt-text-secondary" />
          <span class="qt-text-label">Wardrobe Pictures</span>
          <span class="qt-text-label-xs">{{ query.isLoading() ? '…' : total() + (total() === 1 ? ' picture' : ' pictures') }}</span>
        </button>

        <p class="qt-text-label-xs mt-1 ml-6">
          Every likeness the house has sketched of the garments within {{ entityName() }}’s reach — from {{ entityName() }}’s own wardrobe, the wardrobes of any company {{ entityName() }} keeps, and the Quilltap General collection. Each plate bears a little card naming the garment and the wardrobe it hangs in.
        </p>

        @if (expanded()) {
          <div class="mt-4">
            @if (query.isLoading()) {
              <div class="qt-loading-state">
                <div class="animate-spin rounded-full h-6 w-6 border-b-2 qt-border-primary"></div>
              </div>
            } @else {
              <div class="grid gap-2" [style.grid-template-columns]="'repeat(auto-fill, minmax(' + thumbnailSize() + 'px, 1fr))'">
                @for (image of images(); track image.id) {
                  <div class="relative group">
                    <button
                      type="button"
                      class="relative aspect-square w-full overflow-hidden rounded-lg qt-bg-muted hover:ring-2 hover:qt-ring-brand focus:outline-none focus:ring-2 qt-focus-ring transition-all"
                      [attr.aria-label]="missing().has(image.id) ? image.filename : null"
                      (click)="selectedIndex.set($index)"
                    >
                      @if (missing().has(image.id)) {
                        <div class="absolute inset-0 flex items-center justify-center qt-text-secondary"><qt-icon name="image" class="w-8 h-8" /></div>
                      } @else {
                        <img [src]="image.url" [alt]="image.filename" class="absolute inset-0 w-full h-full object-cover" (error)="markMissing(image.id)" />
                      }
                      <div class="qt-gallery-caption absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 text-left pointer-events-none" [attr.title]="itemName(image) + ' — ' + image.locationLabel">
                        <div class="qt-gallery-caption-title truncate">{{ itemName(image) }}</div>
                        <div class="qt-gallery-caption-detail truncate">{{ image.locationLabel }}</div>
                      </div>
                      @if (image.generationModeration) {
                        <div class="absolute top-1 left-1 flex flex-col items-start gap-1"><qt-uncensored-badge [moderation]="image.generationModeration" /></div>
                      }
                    </button>
                    <div class="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      @if (!missing().has(image.id)) {
                        <button
                          type="button"
                          class="p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary hover:qt-bg-primary hover:qt-text-on-primary transition-colors"
                          title="Download image"
                          aria-label="Download image"
                          (click)="download(image)"
                        ><qt-icon name="download" class="w-4 h-4" /></button>
                      }
                    </div>
                  </div>
                }
              </div>
            }
          </div>
        }

        @if (selected(); as image) {
          <qt-image-detail-modal
            [image]="image"
            [hasPrevious]="selectedIndex() > 0"
            [hasNext]="selectedIndex() < images().length - 1"
            (closed)="selectedIndex.set(-1)"
            (previous)="selectedIndex.set(selectedIndex() - 1)"
            (next)="selectedIndex.set(selectedIndex() + 1)"
            (avatarSet)="refreshed.emit()"
          />
        }
      </section>
    }
  `,
})
export class WardrobeImagesSection {
  readonly characterId = input.required<string>();
  readonly entityName = input.required<string>();
  /** The narrowest a tile may be, in pixels. */
  readonly thumbnailSize = input(120);

  /** Something here changed the character: read it again. */
  readonly refreshed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly expanded = signal(false);
  protected readonly selectedIndex = signal(-1);
  protected readonly missing = signal<ReadonlySet<string>>(new Set());

  protected readonly query = injectQuery(() => {
    const id = this.characterId();
    return {
      queryKey: queryKeys.characters.wardrobeImages(id),
      queryFn: ({ signal: aborted }: { signal: AbortSignal }) =>
        apiFetch<WardrobeImagesListResponse>(`/api/v1/characters/${id}/wardrobe-images`, { signal: aborted }),
    };
  });
  protected readonly images = computed(() => (this.query.data()?.entries ?? []).map(toWardrobeGalleryImage));
  protected readonly total = computed(() => this.query.data()?.total ?? 0);
  /** The picture opened, as the detail viewer takes it: its id is its link id. */
  protected readonly selected = computed((): ImageData | null => {
    const image = this.images()[this.selectedIndex()];
    if (!image) return null;
    return {
      id: image.id,
      filename: image.filename,
      filepath: image.fullUrl,
      url: image.fullUrl,
      mimeType: image.mimeType ?? 'image/webp',
      size: image.size,
      width: image.width,
      height: image.height,
      createdAt: image.createdAt,
      tags: [],
    };
  });

  protected itemName(image: WardrobeGalleryImage): string {
    return image.itemArchived ? `${image.itemTitle} (archived)` : image.itemTitle;
  }

  protected markMissing(id: string): void {
    this.missing.update((ids) => new Set(ids).add(id));
    console.warn('Wardrobe picture failed to load', { imageId: id });
  }

  protected async download(image: WardrobeGalleryImage): Promise<void> {
    try {
      await downloadFetchedFile(image.fullUrl, image.filename);
    } catch (error) {
      this.toasts.error('Failed to download image');
      console.error('Error downloading wardrobe picture', { characterId: this.characterId(), imageId: image.id, error: getErrorMessage(error) });
    }
  }
}
