import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { downloadImageUrl } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import type { PictureModalView } from '../generate-image/image-generator';
import { FullScreenImageViewer, ViewerCaption, ViewerCorner, type FullScreenImageAction } from '../library/full-screen-image-viewer';
import { StoredFileDelete, onlyInChat } from '../library/stored-file-delete';

/**
 * Whether a chat file's delete was refused because the file itself is gone. The route also answers
 * 404 when the file is there but no chat claims it ("Chat not found"): that one still has to be said.
 */
function fileAlreadyGone(error: unknown): boolean {
  return error instanceof ApiFetchError && error.status === 404 && apiErrorMessage(error, '') === 'File not found';
}

/** Whose photo album a chat's picture may be kept in. */
export interface AlbumOwner {
  id: string;
  name: string;
}

/** A picture, and what may be done with it. */
export interface ImageModalView extends PictureModalView {
  /** The chat file's id; without it a picture can only be looked at, taken and shared. */
  fileId?: string;
  /** The chat the picture is shown in: a picture of its own is taken off its messages without a second question. */
  chatId?: string;
  /** The characters whose albums are offered. */
  albums?: readonly AlbumOwner[];
  /** The picture was deleted; the view is closed after. */
  deleted?: () => void;
}

/**
 * A picture from the chat, full screen, with Download, Copy, Share and, for a
 * chat's own file, the albums it can be kept in and Delete, drawn in the frame
 * every full-screen picture shares.
 */
@Component({
  selector: 'qt-image-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FullScreenImageViewer, Icon, ViewerCaption, ViewerCorner],
  host: { class: 'contents' },
  template: `
    <qt-full-screen-image-viewer
      [src]="view().src"
      [alt]="view().filename"
      [imageId]="view().fileId ?? ''"
      [filename]="view().filename"
      [missingCleanup]="removeMissing"
      [actions]="actions()"
      [keyboardActive]="!asking()"
      zIndexClass="z-[100]"
      (closed)="view().close()"
    >
      <ng-container qtViewerCaption>{{ view().filename }}</ng-container>
      @if (view().fileId) {
        <button
          qtViewerCorner
          type="button"
          class="p-2 qt-bg-destructive/80 hover:qt-bg-destructive rounded-full qt-text-overlay transition-colors disabled:opacity-50"
          title="Delete image"
          aria-label="Delete image"
          [disabled]="deleting()"
          (click)="remove()"
        >
          <qt-icon name="trash" class="w-6 h-6" />
        </button>
      }
    </qt-full-screen-image-viewer>
  `,
})
export class ImageModal {
  readonly view = input.required<ImageModalView>();

  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly files = inject(StoredFileDelete);

  protected readonly keeping = signal(false);
  protected readonly deleting = signal(false);
  /** A question is up over the picture, and Escape is its. */
  protected readonly asking = signal(false);

  protected readonly actions = computed<FullScreenImageAction[]>(() => {
    const albums = this.view().fileId ? (this.view().albums ?? []) : [];
    return [
      ...albums.map(
        (owner): FullScreenImageAction => ({
          icon: 'user',
          label: `Save to ${owner.name}'s photo album`,
          disabled: this.keeping(),
          run: () => void this.keep(owner),
        }),
      ),
      { icon: 'download', label: 'Download', run: () => void this.download() },
      { icon: 'copy', label: 'Copy to clipboard', run: () => void this.copy() },
    ];
  });

  private async download(): Promise<void> {
    try {
      await downloadImageUrl(this.view().src, this.view().filename);
    } catch (error) {
      console.error('Failed to download image:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download image');
    }
  }

  private async copy(): Promise<void> {
    try {
      await copyImageToClipboard(this.view().src);
      this.toasts.success('Image copied to clipboard');
    } catch (error) {
      console.error('Failed to copy image to clipboard:', error);
      this.toasts.error('Failed to copy image to clipboard');
    }
  }

  private async keep(owner: AlbumOwner): Promise<void> {
    this.keeping.set(true);
    try {
      await apiFetch(`/api/v1/characters/${owner.id}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // A chat file's id is its stored file's link id.
        body: JSON.stringify({ linkId: this.view().fileId }),
      });
      this.toasts.success(`Saved to ${owner.name}'s photo album`);
    } catch (error) {
      console.error('Failed to save to a photo album:', { error: getErrorMessage(error) });
      this.toasts.error(getErrorMessage(error, 'Failed to save to photo album'));
    } finally {
      this.keeping.set(false);
    }
  }

  protected async remove(): Promise<void> {
    this.asking.set(true);
    try {
      const confirmed = await this.dialogs.confirm({
        body: 'Permanently delete this photo? This cannot be undone.',
        confirmLabel: 'Delete photo',
        tone: 'danger',
      });
      if (!confirmed) return;
      this.deleting.set(true);
      if ((await this.requestDelete()) === 'kept') return;
      this.toasts.success('Image deleted');
      this.view().deleted?.();
      this.view().close();
    } catch (error) {
      console.error('Failed to delete image:', { error: getErrorMessage(error) });
      this.toasts.error(getErrorMessage(error, 'Failed to delete image'));
    } finally {
      this.asking.set(false);
      this.deleting.set(false);
    }
  }

  /** The one delete door: a use outside this chat, or a file that is not this chat's own, brings a second question first. */
  private requestDelete(): Promise<'deleted' | 'kept'> {
    const { fileId, filename, chatId } = this.view();
    return this.files.request(`/api/v1/chat-files/${fileId}`, filename, { expectedUses: onlyInChat(chatId), chatId });
  }

  /**
   * The picture's bytes are gone: clear what still names it, through the same door, with every use
   * listed first. A file already gone leaves nothing to clear, which is what was asked for (#973).
   */
  protected readonly removeMissing = async (): Promise<'deleted' | 'kept' | void> => {
    const { fileId, filename, chatId, deleted } = this.view();
    if (!fileId) return;
    const outcome = await this.files.request(`/api/v1/chat-files/${fileId}`, filename, { chatId }).catch((error: unknown) => {
      if (!fileAlreadyGone(error)) throw error;
      console.debug('[ImageModal] The missing picture was already gone', { fileId });
      return 'deleted' as const;
    });
    if (outcome === 'deleted') deleted?.();
    return outcome;
  };
}
