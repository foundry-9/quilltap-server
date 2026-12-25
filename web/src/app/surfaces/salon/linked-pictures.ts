import { Injectable } from '@angular/core';

import { ItemDialog } from '../item-browser/item-dialog';
import type { ChatImageViewer } from '../qtap-links/doors';

/**
 * Shows the picture a `qtap://` link in a chat names over the whole window:
 * the links' `ChatImageViewer` (`app.config.ts` provides it as that). Its code
 * is fetched the first time it is wanted.
 */
@Injectable({ providedIn: 'root' })
export class LinkedPictures extends ItemDialog<{ src: string; filename: string }> implements ChatImageViewer {
  protected readonly load = () => import('./linked-picture').then((m) => m.LinkedPicture);

  override open(image: { src: string; filename: string }): void {
    super.open(image);
  }
}
