import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { downloadGalleryEntry } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { galleryProvenance } from '@/lib/ui/salon/gallery-provenance';

import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import {
  FullScreenImageViewer,
  ViewerCaption,
  ViewerCorner,
  type FullScreenImageAction,
} from '../library/full-screen-image-viewer';
import type { GalleryPictureContext } from '../library/photo-gallery-modal';
import { UncensoredBadge } from '../library/uncensored-badge';

/**
 * One picture of the chat's gallery, enlarged: where it came from, the line it
 * hangs beneath, and what may be done with it. The port of
 * `ChatGalleryImageViewModal` (`components/chat/ChatGalleryImageViewModal.tsx`),
 * for the gallery's `pictureView`. Delete is offered only where the chat
 * itself owns the picture.
 */
@Component({
  selector: 'qt-gallery-picture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FullScreenImageViewer, Icon, UncensoredBadge, ViewerCaption, ViewerCorner],
  host: { class: 'contents' },
  template: `
    @let entry = view().$implicit;
    <qt-full-screen-image-viewer
      [src]="entry.url"
      [alt]="entry.filename"
      [imageId]="entry.id"
      [filename]="entry.filename"
      [actions]="actions()"
      [hasPrevious]="view().hasPrevious"
      [hasNext]="view().hasNext"
      [keyboardActive]="!covered()"
      (previous)="view().previous()"
      (next)="view().next()"
      (closed)="view().close()"
    >
      <ng-container qtViewerCaption>
        <div class="flex items-center justify-center gap-2">
          <span>{{ entry.filename }}</span>
          <qt-uncensored-badge [moderation]="entry.generationModeration" />
        </div>
        <div class="text-xs opacity-80">
          {{ provenance() }}
          @if (entry.messageId; as messageId) {
            ·
            <button type="button" class="qt-link underline" (click)="view().jump(messageId)">Jump to message</button>
          }
        </div>
      </ng-container>
      @if (entry.deletable) {
        <button
          qtViewerCorner
          type="button"
          class="p-2 qt-bg-destructive/80 hover:qt-bg-destructive rounded-full qt-text-overlay transition-colors cursor-pointer"
          title="Delete image permanently"
          aria-label="Delete image permanently"
          (click)="view().remove()"
        >
          <qt-icon name="trash" class="w-6 h-6" />
        </button>
      }
    </qt-full-screen-image-viewer>
  `,
})
export class GalleryPicture {
  readonly view = input.required<GalleryPictureContext>();
  /** A dialog is up over the picture, and the keys are its. */
  readonly covered = input(false);

  private readonly toasts = inject(ToastService);

  protected readonly provenance = computed(() => {
    const entry = this.view().$implicit;
    const links = entry.linkSummary?.count ?? 0;
    return galleryProvenance(entry) + (links > 0 ? ` · [${links} link${links === 1 ? '' : 's'}]` : '');
  });
  protected readonly actions = computed<FullScreenImageAction[]>(() => [
    { icon: 'bookmark', label: 'Save to a photo album', run: () => this.view().save() },
    { icon: 'download', label: 'Download', run: () => void this.download() },
    { icon: 'copy', label: 'Copy to clipboard', run: () => void this.copy() },
  ]);

  private async copy(): Promise<void> {
    try {
      await copyImageToClipboard(this.view().$implicit.url);
      this.toasts.success('Image copied to clipboard');
    } catch (error) {
      console.error('Failed to copy image to clipboard:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to copy image to clipboard');
    }
  }

  private async download(): Promise<void> {
    try {
      await downloadGalleryEntry(this.view().$implicit);
    } catch (error) {
      console.error('Failed to download image:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download image');
    }
  }
}
