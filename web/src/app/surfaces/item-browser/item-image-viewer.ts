// `lib/download-utils.ts` and `lib/clipboard-utils.ts` read the Electron shell's
// bridge (`window.quilltap`), whose type is a global declaration.
/// <reference path="../../../../../types/quilltap-bridge.d.ts" />

import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  InjectionToken,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  type Type,
} from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { downloadImageUrl } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import type { ItemKind } from '@/lib/folder-browser/item-kind';
import { ITEM_PICTURE_KINDS, pictureFilename } from '@/lib/folder-browser/item-picture';
import type { IconName } from '@/lib/icons/registry';
import { wardrobeImageUrl } from '@/lib/wardrobe/item-images-client';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { ToastService } from '../../ui/toast.service';
import { NotPortedNotice } from '../../workspace/doors';

/**
 * What the full-screen frame is handed: the props React's
 * `FullScreenImageViewer` takes, as one value.
 */
export interface FullScreenImageView {
  src: string;
  alt: string;
  /** Id handed to the missing-image placeholder's clean-up. */
  imageId: string;
  filename: string;
  /** Buttons before Share and Close, left to right. */
  actions: { icon: IconName; label: string; run: () => void }[];
  /** The caption's two lines. */
  caption: { title: string; note: string | null };
  /** Whether there is another picture to walk to; `previous` and `next` do it. */
  walkable: boolean;
  /**
   * Whether to offer Previous and Next just now: both wherever the pictures
   * are walkable, but for a list with ends (the Wardrobe's history), which
   * offers neither past its first nor past its last.
   */
  hasPrevious: boolean;
  hasNext: boolean;
  /** False while a dialog opened from the viewer is up, so Escape closes only that. */
  keyboardActive: boolean;
  zIndexClass: string;
  close: () => void;
  previous: () => void;
  next: () => void;
  /** Clears a picture whose bytes are gone; the frame closes after it. */
  removeMissing: () => Promise<void>;
}

/** What the save dialog is handed: the props React's `SaveImageDialog` takes, as one value. */
export interface ItemImageSaveRequest {
  target: { kind: ItemKind; itemId: string; container: WardrobeContainer; fileId: string };
  attachments: { id: string; filename: string; filepath: string; mimeType: string }[];
  overlayClass: string;
  close: () => void;
  saved: (info: { mountPoint: string }) => void;
}

/**
 * The full-screen frame (`components/images/FullScreenImageViewer.tsx`, lane
 * L18): a component with one input, `view`, a {@link FullScreenImageView}.
 * Absent until that lane provides it; the viewer then says it is not ported.
 */
export const FULL_SCREEN_IMAGE_FRAME = new InjectionToken<Type<unknown>>('qt full-screen image frame');

/**
 * The save-to-a-store dialog (`components/chat/SaveImageDialog.tsx`, lane
 * L3): a component with one input, `request`, an {@link ItemImageSaveRequest}.
 * Absent until that lane provides it.
 */
export const SAVE_IMAGE_DIALOG = new InjectionToken<Type<unknown>>('qt save image dialog');

/**
 * A Wardrobe item's, Inventory object's, Atlas entry's or disguise's picture,
 * full screen: the port of `ItemImageViewer`
 * (`components/item-browser/ItemImageViewer.tsx`).
 *
 * The frame with three buttons: Save (offered every document store), Download
 * and Copy. When the picture's bytes are missing, the frame's Remove deletes
 * it through the kind's images route rather than the generic image delete,
 * which knows nothing about the item's links or its current-picture pointer
 * (bug 194), and refreshes the kind's queries.
 *
 * The frame and the save dialog are other lanes' ({@link FULL_SCREEN_IMAGE_FRAME},
 * {@link SAVE_IMAGE_DIALOG}).
 */
@Component({
  selector: 'qt-item-image-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet],
  host: { class: 'contents' },
  template: `
    @if (frame) {
      <ng-container [ngComponentOutlet]="frame" [ngComponentOutletInputs]="{ view: view() }" />
    }
    @if (saving() && saveDialog) {
      <ng-container [ngComponentOutlet]="saveDialog" [ngComponentOutletInputs]="{ request: saveRequest() }" />
    }
  `,
})
export class ItemImageViewer {
  readonly kind = input.required<ItemKind>();
  readonly itemId = input.required<string>();
  readonly itemTitle = input.required<string>();
  /** The item's home container: the images route is addressed through it. */
  readonly container = input.required<WardrobeContainer>();
  /** The picture on show. */
  readonly fileId = input.required<string>();
  /** Optional caption line under the title (e.g. "Current picture"). */
  readonly note = input<string | null>(null);
  /** There is more than one picture: Previous and Next are offered. */
  readonly walkable = input(false);
  /** The first picture of a list with ends: no Previous. */
  readonly atStart = input(false);
  /** The last picture of a list with ends: no Next. */
  readonly atEnd = input(false);

  readonly closed = output<void>();
  readonly previousChosen = output<void>();
  readonly nextChosen = output<void>();

  protected readonly frame = inject(FULL_SCREEN_IMAGE_FRAME, { optional: true });
  protected readonly saveDialog = inject(SAVE_IMAGE_DIALOG, { optional: true });
  private readonly notPorted = inject(NotPortedNotice);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);

  protected readonly saving = signal(false);
  private readonly spec = computed(() => ITEM_PICTURE_KINDS[this.kind()]);
  private readonly src = computed(() => wardrobeImageUrl(this.fileId()));
  private readonly filename = computed(() => pictureFilename(this.itemTitle(), this.spec().fallbackStem));

  protected readonly view = computed<FullScreenImageView>(() => ({
    src: this.src(),
    alt: `Picture of ${this.itemTitle()}`,
    imageId: this.fileId(),
    filename: this.filename(),
    actions: [
      { icon: 'bookmark', label: 'Save to a document store', run: () => this.save() },
      {
        icon: 'download',
        label: 'Download',
        run: () => void this.guard('download', () => downloadImageUrl(this.src(), this.filename())),
      },
      {
        icon: 'copy',
        label: 'Copy to clipboard',
        run: () => void this.guard('copy', () => copyImageToClipboard(this.src()), 'Image copied to clipboard'),
      },
    ],
    caption: { title: this.itemTitle(), note: this.note() },
    walkable: this.walkable(),
    hasPrevious: this.walkable() && !this.atStart(),
    hasNext: this.walkable() && !this.atEnd(),
    keyboardActive: !this.saving(),
    zIndexClass: 'z-[90]',
    close: () => this.closed.emit(),
    previous: () => this.previousChosen.emit(),
    next: () => this.nextChosen.emit(),
    removeMissing: () => this.removeMissing(),
  }));
  protected readonly saveRequest = computed<ItemImageSaveRequest>(() => ({
    target: { kind: this.kind(), itemId: this.itemId(), container: this.container(), fileId: this.fileId() },
    attachments: [{ id: this.fileId(), filename: this.filename(), filepath: this.src(), mimeType: 'image/webp' }],
    overlayClass: 'z-[100]',
    close: () => this.saving.set(false),
    saved: (info) => this.toasts.success(`Saved to ${info.mountPoint}`),
  }));

  constructor() {
    if (this.frame) return;
    // Nothing would be drawn, and nothing could be closed: say so and step aside.
    afterNextRender(() => {
      this.notPorted.say('The full-screen picture viewer');
      this.closed.emit();
    });
  }

  private save(): void {
    if (this.saveDialog) this.saving.set(true);
    else this.notPorted.say('Saving a picture to a document store');
  }

  private async removeMissing(): Promise<void> {
    const spec = this.spec();
    await spec.deleteMissing(this.itemId(), this.container(), this.fileId());
    await this.queryClient.invalidateQueries({ queryKey: spec.refreshKey });
  }

  /** Run an action, toasting its failure (and, given `done`, its success). */
  private async guard(verb: 'download' | 'copy', act: () => Promise<unknown>, done?: string): Promise<void> {
    try {
      await act();
      if (done) this.toasts.success(done);
    } catch (error) {
      console.error(`Failed to ${verb} ${this.spec().label}:`, { error: getErrorMessage(error) });
      this.toasts.error(verb === 'copy' ? 'Failed to copy image to clipboard' : `Failed to ${verb} image`);
    }
  }
}
