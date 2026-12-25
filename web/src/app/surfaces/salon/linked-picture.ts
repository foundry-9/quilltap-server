import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { injectItemDialog } from '../item-browser/item-dialog';
import { ImageModal, type ImageModalView } from './image-modal';

/** The window-level mount of a picture a `qtap://` link names ({@link LinkedPictures}). */
@Component({
  selector: 'qt-linked-picture',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageModal],
  host: { class: 'contents' },
  template: `
    @if (picture(); as view) {
      <qt-image-modal [view]="view" />
    }
  `,
})
export class LinkedPicture {
  private readonly service = injectItemDialog<{ src: string; filename: string }>();
  protected readonly picture = computed<ImageModalView | null>(() => {
    const image = this.service.isOpen() ? this.service.context() : null;
    return image && { ...image, close: () => this.service.close() };
  });
}
