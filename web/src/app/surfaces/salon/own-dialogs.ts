import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, output, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';
import { keepGeneratedImages, type KeptPictureGroup } from '@/lib/ui/image-generation/requests';

import { MemoryCascadeDialog } from '../../ui/memory-cascade-dialog';
import { ToastService } from '../../ui/toast.service';
import { GenerateImageDialog } from '../generate-image/generate-image-dialog';
import { EditEnclaveModal } from '../new-chat/edit-enclave-modal';
import { ImageModal, type AlbumOwner, type ImageModalView } from './image-modal';
import { LibraryFilePicker } from './library-file-picker';
import { ReattributeDialog } from './reattribute-dialog';
import { SalonDialogs } from './salon-dialogs';
import { SalonPictures } from './salon-pictures';
import { SalonSession } from './salon-session';
import { SaveImageDialog, type SaveImageRequest } from './save-image-dialog';

/**
 * The dialogs of the chat itself, each drawn while what it is about is set. The
 * others are opened by name through `SalonDialogs`.
 */
@Component({
  selector: 'qt-salon-own-dialogs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EditEnclaveModal, GenerateImageDialog, ImageModal, LibraryFilePicker, MemoryCascadeDialog, ReattributeDialog, SaveImageDialog],
  host: { class: 'contents' },
  template: `
    @if (picture(); as view) {
      <qt-image-modal [view]="view" />
    }
    @if (saveRequest(); as request) {
      <qt-save-image-dialog [request]="request" />
    }
    @if (session.libraryPickerOpen()) {
      <qt-library-file-picker
        [chatId]="session.chatId()"
        (attached)="session.data.fetchChat()"
        (closed)="session.libraryPickerOpen.set(false)"
      />
    }
    @if (session.generateImageOpen()) {
      <qt-generate-image-dialog
        [chatId]="session.chatId()"
        [participants]="session.chat()?.participants ?? []"
        [impersonatingParticipantIds]="session.chat()?.impersonatingParticipantIds"
        (imagesKept)="keepImages($event)"
        (closed)="session.generateImageOpen.set(false)"
      />
    }
    @if (session.editingEnclave()) {
      <qt-edit-enclave-modal
        [chatId]="session.chatId()"
        [currentTitle]="session.chat()?.title ?? ''"
        [through]="changing"
        (saved)="session.editingEnclave.set(false); session.data.fetchChat()"
        (closed)="session.editingEnclave.set(false)"
      />
    }
    @if (session.reattributing()) {
      <qt-reattribute-dialog (done)="reattributed($event)" />
    }
    <qt-memory-cascade-dialog
      [open]="actions.memoryQuestion() !== null"
      [act]="actions.memoryQuestion()?.act ?? 'delete'"
      [memoryCount]="actions.memoryQuestion()?.memoryCount ?? 0"
      [memoryCountBeyondLine]="actions.memoryQuestion()?.memoryCountBeyondLine ?? 0"
      [savedAction]="actions.memoryQuestion()?.savedAction ?? null"
      [memorySource]="actions.memoryQuestion()?.memorySource ?? null"
      [rereadable]="actions.memoryQuestion()?.rereadable ?? true"
      [busy]="actions.answeringMemoryQuestion()"
      [isSwipeGroup]="actions.memoryQuestion()?.isSwipeGroup ?? false"
      [swipeCount]="actions.memoryQuestion()?.swipeCount ?? 1"
      (closed)="actions.memoryQuestion.set(null)"
      (confirmed)="actions.answerMemoryQuestion($event.action, $event.rememberChoice)"
    />
  `,
})
export class SalonOwnDialogs {
  /** Bring a line into view. */
  readonly messageWanted = output<string>();

  protected readonly session = inject(SalonSession);
  protected readonly changing = <T>(write: Promise<T>): Promise<T> => this.session.data.changing(write);
  protected readonly actions = this.session.actions;
  private readonly pictures = inject(SalonPictures);
  private readonly dialogs = inject(SalonDialogs);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);

  /** Whose albums a picture of this chat is offered: its first character's, and the operator's. */
  private readonly albums = computed<AlbumOwner[]>(() => {
    const seats = (this.session.chat()?.participants ?? []).filter((p) => p.type === 'CHARACTER' && p.isActive && p.character);
    const first = seats[0]?.character;
    const mine = seats.find((p) => p.controlledBy === 'user')?.character;
    return [first, mine]
      .filter((c, i, all): c is NonNullable<typeof c> => !!c && all.findIndex((other) => other?.id === c.id) === i)
      .map(({ id, name }) => ({ id, name }));
  });

  protected readonly picture = computed<ImageModalView | null>(() => {
    const open = this.pictures.viewing();
    return open
      ? {
          src: open.src,
          filename: open.filename,
          fileId: open.fileId,
          chatId: this.session.chatId(),
          albums: this.albums(),
          close: () => this.pictures.viewing.set(null),
          deleted: () => void this.session.data.fetchChat(),
        }
      : null;
  });

  protected readonly saveRequest = computed<SaveImageRequest | null>(() => {
    const saving = this.pictures.saving();
    return saving
      ? {
          target: { kind: 'message', chatId: this.session.chatId(), messageId: saving.messageId, fileId: saving.fileId },
          attachments: saving.attachments,
          close: () => this.pictures.saving.set(null),
          saved: ({ mountPoint }) => this.toasts.success(`Saved to ${mountPoint}`),
        }
      : null;
  });

  private later: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.later !== null) clearTimeout(this.later);
    });
    // The dialog answers it through ComposerState.
    effect(() => {
      if (this.session.composer.conflict()) untracked(() => void this.dialogs.open('file-conflict'));
    });
    // An all-character room the server has paused asks what to do next, each time it becomes paused.
    const held = computed(() => this.session.chat()?.isPaused === true && this.session.isAllLLM());
    effect(() => {
      if (held()) untracked(() => void this.dialogs.open('all-llm-pause'));
    });
  }

  /** File each attempt's chosen pictures for the chat, and attach those the server kept to the next line. */
  protected async keepImages(groups: KeptPictureGroup[]): Promise<void> {
    const kept: KeptPictureGroup['images'] = [];
    for (const group of groups) {
      try {
        await keepGeneratedImages(this.session.chatId(), group);
        kept.push(...group.images);
      } catch (err) {
        console.error('Failed to keep generated pictures:', getErrorMessage(err));
        this.toasts.error('Those pictures are painted and stored, but the Lantern could not file them for this chat.');
      }
    }
    if (kept.length === 0) return;
    void this.session.data.fetchChat();
    this.session.composer.addAttachments(
      kept.map((image) => ({ ...image, url: image.filepath.startsWith('/') ? image.filepath : `/${image.filepath}` })),
    );
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.gallery(this.session.chatId()) });
  }

  protected async reattributed(messageId: string): Promise<void> {
    await this.session.data.fetchChat();
    this.later = setTimeout(() => this.messageWanted.emit(messageId), 100);
  }
}
