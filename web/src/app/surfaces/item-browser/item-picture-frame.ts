import { ChangeDetectionStrategy, Component, input, type Provider } from '@angular/core';

import { FullScreenImageViewer, ViewerCaption } from '../library/full-screen-image-viewer';
import { FULL_SCREEN_IMAGE_FRAME, type FullScreenImageView } from './item-image-viewer';

/**
 * An item's picture in the shared full-screen frame: what `qt-item-image-viewer`
 * asks {@link FULL_SCREEN_IMAGE_FRAME} for, drawn by `qt-full-screen-image-viewer`.
 */
@Component({
  selector: 'qt-item-picture-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FullScreenImageViewer, ViewerCaption],
  host: { class: 'contents' },
  template: `
    @let shown = view();
    <qt-full-screen-image-viewer
      [src]="shown.src"
      [alt]="shown.alt"
      [imageId]="shown.imageId"
      [filename]="shown.filename"
      [missingCleanup]="shown.removeMissing"
      [actions]="shown.actions"
      [hasPrevious]="shown.hasPrevious"
      [hasNext]="shown.hasNext"
      [keyboardActive]="shown.keyboardActive"
      [zIndexClass]="shown.zIndexClass"
      (previous)="shown.previous()"
      (next)="shown.next()"
      (closed)="shown.close()"
    >
      <ng-container qtViewerCaption>
        <div>{{ shown.caption.title }}</div>
        @if (shown.caption.note) {
          <div class="text-xs opacity-80">{{ shown.caption.note }}</div>
        }
      </ng-container>
    </qt-full-screen-image-viewer>
  `,
})
export class ItemPictureFrame {
  readonly view = input.required<FullScreenImageView>();
}

/** A family's control lists this in its `providers`, so its rows' and its editor's pictures open full screen. */
export const ITEM_PICTURE_FRAME: Provider = { provide: FULL_SCREEN_IMAGE_FRAME, useValue: ItemPictureFrame };
