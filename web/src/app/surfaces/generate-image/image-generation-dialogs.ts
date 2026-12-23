import { Injectable } from '@angular/core';

import type { PictureContextType, PictureOrientation } from '@/lib/ui/image-generation/picture-choices';

import { ItemDialog } from '../item-browser/item-dialog';

/** What a picture is generated for. */
export interface ImageGenerationRequest {
  contextType?: PictureContextType;
  contextId?: string;
  orientation?: PictureOrientation;
}

/**
 * Opens the quick Generate Image dialog on the window and answers what it
 * made: `await inject(ImageGenerationDialogs).open({ contextType: 'CHARACTER', contextId })`.
 * The dialog's code is fetched the first time it is wanted.
 *
 * It fits the Library's `ImageGenerationDoor` (the image upload dialog's
 * "Generate with AI"): `{ provide: ImageGenerationDoor, useExisting: ImageGenerationDialogs }`.
 */
@Injectable({ providedIn: 'root' })
export class ImageGenerationDialogs extends ItemDialog<ImageGenerationRequest> {
  private answer: ((linkIds: string[] | null) => void) | null = null;

  protected readonly load = () => import('./image-generation-dialog-host').then((m) => m.ImageGenerationDialogHost);

  /** The link ids of the pictures made, or null when the dialog was closed without keeping any. */
  override open(request?: ImageGenerationRequest): Promise<string[] | null> {
    this.finish(null);
    return new Promise((resolve) => {
      this.answer = resolve;
      super.open(request);
    });
  }

  /** The dialog could not be fetched, or was dismissed: nothing was made. */
  override close(): void {
    this.finish(null);
  }

  /** Close the dialog with what it made. */
  finish(linkIds: string[] | null): void {
    super.close();
    const answer = this.answer;
    this.answer = null;
    answer?.(linkIds);
  }
}
