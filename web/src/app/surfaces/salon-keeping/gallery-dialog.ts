import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';

import { PhotoGalleryModal, type GallerySaveContext } from '../library/photo-gallery-modal';
import { MessageReveal } from '../salon/message-reveal';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { SaveImageDialog, type SaveImageRequest } from '../salon/save-image-dialog';
import { GalleryPicture } from './gallery-picture';

/** L3's save dialog, on a picture of the gallery. */
@Component({
  selector: 'qt-gallery-save',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SaveImageDialog],
  host: { class: 'contents' },
  template: `<qt-save-image-dialog [request]="request()" />`,
})
export class GallerySave {
  readonly chatId = input.required<string>();
  readonly saving = input.required<GallerySaveContext>();

  protected readonly request = computed<SaveImageRequest>(() => {
    const { $implicit: entry, close, saved } = this.saving();
    return {
      target: { kind: 'chat', chatId: this.chatId(), fileId: entry.id },
      attachments: [{ id: entry.id, filename: entry.filename, filepath: entry.url, mimeType: entry.mimeType }],
      close,
      saved: ({ mountPoint }) => saved(mountPoint),
    };
  });

  constructor() {
    // While it is up, the keys are its and not the picture's under it.
    const dialog = inject(ChatGalleryDialog);
    dialog.saveOpen.set(true);
    inject(DestroyRef).onDestroy(() => dialog.saveOpen.set(false));
  }
}

/**
 * Every picture in the chat: L18's gallery with this lane's enlarged picture
 * and L3's save dialog in it, as the Salon opens it.
 */
@Component({
  selector: 'qt-chat-gallery-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GalleryPicture, GallerySave, PhotoGalleryModal],
  host: { class: 'contents' },
  template: `
    <qt-photo-gallery-modal
      [open]="true"
      [chatId]="session.chatId()"
      [pictureView]="picture"
      [saveDialog]="save"
      (imageDeleted)="session.data.fetchChat()"
      (messageChosen)="reveal.reveal($event)"
      (closed)="dialog.close()"
    />
    <ng-template #picture let-entry let-hasPrevious="hasPrevious" let-hasNext="hasNext" let-previous="previous" let-next="next" let-close="close" let-remove="remove" let-keep="save" let-jump="jump">
      <qt-gallery-picture [view]="{ $implicit: entry, hasPrevious, hasNext, previous, next, close, remove, save: keep, jump }" [covered]="saveOpen()" />
    </ng-template>
    <ng-template #save let-entry let-close="close" let-saved="saved">
      <qt-gallery-save [chatId]="session.chatId()" [saving]="{ $implicit: entry, close, saved }" />
    </ng-template>
  `,
})
export class ChatGalleryDialog {
  protected readonly dialog = inject(SalonDialogRef);
  protected readonly session = inject(SalonSession);
  protected readonly reveal = inject(MessageReveal);
  readonly saveOpen = signal(false);
}
