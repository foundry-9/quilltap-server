import { Injectable, signal } from '@angular/core';

import type { Message } from '@/lib/ui/salon/types';

/** A picture shown full size. */
export interface OpenPicture {
  src: string;
  filename: string;
  fileId?: string;
}

/** What the Save Image dialog is saving: one of a message's pictures. */
export interface PictureToSave {
  messageId: string;
  fileId: string;
  attachments: NonNullable<Message['attachments']>;
}

/** The picture a person has opened from the chat, and the one they are saving. The Salon's view provides it. */
@Injectable()
export class SalonPictures {
  readonly viewing = signal<OpenPicture | null>(null);
  readonly saving = signal<PictureToSave | null>(null);

  view(src: string, filename: string, fileId?: string): void {
    this.viewing.set({ src, filename, fileId });
  }

  save(message: Message, fileId: string): void {
    this.saving.set({ messageId: message.id, fileId, attachments: message.attachments ?? [] });
  }
}
