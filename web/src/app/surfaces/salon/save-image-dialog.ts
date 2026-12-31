import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { errorSentence } from '@/lib/api/contract/errors';
import { atlasImagesUrl } from '@/lib/atlas/container';
import { disguiseImagesUrl } from '@/lib/disguises/container';
import { getErrorMessage } from '@/lib/error-utils';
import { inventoryImagesUrl } from '@/lib/inventory/container';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { wardrobeItemImagesUrl } from '@/lib/wardrobe/item-images-client';

import { FormActions } from '../../ui/form-actions';
import { Modal, ModalFooter } from '../../ui/modal';
import type { ItemImageSaveRequest } from '../item-browser/item-image-viewer';

type AlbumKind = 'character' | 'project' | 'document-store' | 'general';

interface AlbumOption {
  mountPointId: string;
  name: string;
  kind: AlbumKind;
  isUserCharacter?: boolean;
  isDefault?: boolean;
  /** Its store is frozen, and takes no picture. */
  frozen?: true;
}

/**
 * The door the dialog was opened from: a message's Save button, the chat's
 * gallery, or an item's picture. Each has a save route of its own, whose guard
 * is that the picture is that message's, that gallery's or that item's.
 */
export type SaveImageTarget =
  | { kind: 'message'; chatId: string; messageId: string; fileId: string }
  | { kind: 'chat'; chatId: string; fileId: string }
  | ItemImageSaveRequest['target'];

export interface SaveImageRequest {
  target: SaveImageTarget;
  /** The pictures to choose from: a message may carry several. */
  attachments: { id: string; filename: string; filepath: string; mimeType: string }[];
  overlayClass?: string;
  close: () => void;
  saved?: (info: { mountPoint: string; relativePath: string }) => void;
}

const KINDS: ReadonlyArray<{ kind: AlbumKind; label: string }> = [
  { kind: 'character', label: 'Character' },
  { kind: 'project', label: 'Project' },
  { kind: 'document-store', label: 'Document Store' },
  { kind: 'general', label: 'Quilltap General' },
];

function itemUrl(target: ItemImageSaveRequest['target'], action: 'save-targets' | 'save-to-store'): string {
  switch (target.kind) {
    case 'wardrobe':
      return wardrobeItemImagesUrl(target.itemId, target.container, action);
    case 'inventory':
      return inventoryImagesUrl(target.container, target.itemId, action);
    case 'atlas':
      return atlasImagesUrl(target.container, target.itemId, action);
    case 'disguises':
      return disguiseImagesUrl(target.container, target.itemId, action);
  }
}

function albumsOf(target: SaveImageTarget): { url: string; queryKey: readonly unknown[] } {
  if (target.kind === 'message' || target.kind === 'chat') {
    return {
      url: `/api/v1/chats/${target.chatId}?action=photo-albums`,
      queryKey: queryKeys.chats.photoAlbums(target.chatId),
    };
  }
  const url = itemUrl(target, 'save-targets');
  return { url, queryKey: queryKeys.photos.saveTargets(url) };
}

function saveUrl(target: SaveImageTarget): string {
  if (target.kind === 'message') return `/api/v1/chats/${target.chatId}/messages/${target.messageId}?action=save-image`;
  if (target.kind === 'chat') return `/api/v1/chats/${target.chatId}?action=save-image`;
  return itemUrl(target, 'save-to-store');
}

/**
 * Keeps a picture in a photo album. A chat's picture is offered the albums of
 * the chat (its characters', its project's, the linked stores', Quilltap
 * General's); an item's is offered every store.
 *
 * Mount it with `@if`: each opening reads the albums again.
 */
@Component({
  selector: 'qt-save-image-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormActions, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Save image to album"
      maxWidth="lg"
      [showCloseButton]="true"
      [overlayClass]="request().overlayClass ?? ''"
      [dirty]="caption().trim() !== ''"
      [busy]="saving()"
      (closed)="request().close()"
    >
      <div class="space-y-4">
        @if (images().length > 1) {
          <div>
            <span id="save-image-choose-label" class="qt-label">Image</span>
            <div class="flex gap-2 flex-wrap" role="group" aria-labelledby="save-image-choose-label">
              @for (image of images(); track image.id) {
                <button
                  type="button"
                  class="qt-button qt-chat-attachment-button"
                  [class]="image.id === chosen()?.id ? 'ring-2 ring-offset-1' : ''"
                  [attr.aria-pressed]="image.id === chosen()?.id"
                  [attr.title]="image.filename"
                  (click)="chosenId.set(image.id)"
                >
                  <img [src]="srcOf(image.filepath)" [alt]="image.filename" width="64" height="64" class="qt-chat-attachment-image" />
                </button>
              }
            </div>
          </div>
        }

        @if (chosen(); as image) {
          <div class="flex items-start gap-3">
            <img [src]="srcOf(image.filepath)" [alt]="image.filename" width="96" height="96" class="qt-chat-attachment-image" />
            <div class="text-sm qt-text-secondary break-all">{{ image.filename }}</div>
          </div>
        }

        <div>
          <label for="save-image-album" class="qt-label">Album</label>
          @if (albums.isPending()) {
            <div class="text-sm qt-text-secondary">Loading albums…</div>
          } @else if (albums.data() && groups().length === 0) {
            <div class="text-sm qt-text-secondary">{{ noneText() }}</div>
          } @else if (groups().length > 0) {
            <select #album id="save-image-album" class="qt-input w-full" (change)="picked.set(album.value)">
              @for (group of groups(); track group.kind) {
                <optgroup [label]="group.label">
                  @for (option of group.items; track option.mountPointId) {
                    <option [value]="option.mountPointId" [selected]="option.mountPointId === albumId()">{{ nameOf(option) }}</option>
                  }
                </optgroup>
              }
            </select>
          }
        </div>

        <div>
          <label for="save-image-caption" class="qt-label">Caption <span class="qt-text-secondary">(optional)</span></label>
          <input
            #note
            id="save-image-caption"
            type="text"
            class="qt-input w-full"
            placeholder="A short note to remember this image by"
            maxlength="200"
            [value]="caption()"
            (input)="caption.set(note.value)"
          />
        </div>

        @if (error(); as reason) {
          <div class="qt-alert-error text-sm" role="alert">{{ reason }}</div>
        }
      </div>
      <ng-container qtModalFooter>
        <qt-form-actions
          submitLabel="Save image"
          [loading]="saving()"
          [disabled]="!chosen() || !albumId() || albums.isPending()"
          (cancelled)="request().close()"
          (submitted)="save()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class SaveImageDialog {
  readonly request = input.required<SaveImageRequest>();

  protected readonly images = computed(() => this.request().attachments.filter((a) => a.mimeType.startsWith('image/')));
  protected readonly chosenId = signal<string | null>(null);
  protected readonly chosen = computed(() => {
    const id = this.chosenId() ?? this.request().target.fileId;
    return this.images().find((image) => image.id === id) ?? this.images()[0] ?? null;
  });

  protected readonly albums = injectQuery(() => {
    const { url, queryKey } = albumsOf(this.request().target);
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- the key names what the URL is built from (the item's URL itself, or the chat's id)
    return {
      queryKey,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return (await apiFetch<{ albums?: AlbumOption[] }>(url, { signal })).albums ?? [];
        } catch (err) {
          throw new Error(err instanceof ApiFetchError ? `Failed to load photo albums (${err.status})` : getErrorMessage(err));
        }
      },
      staleTime: 0,
      retry: false,
    };
  });
  /** The albums that take a picture: a frozen store's is there only to look into. */
  private readonly open = computed(() => (this.albums.data() ?? []).filter((album) => !album.frozen));
  protected readonly groups = computed(() =>
    KINDS.map(({ kind, label }) => ({ kind, label, items: this.open().filter((a) => a.kind === kind) })).filter(
      (group) => group.items.length > 0,
    ),
  );
  /** The album chosen by hand; until then the default one. */
  protected readonly picked = signal('');
  protected readonly albumId = computed(() => {
    const albums = this.open();
    return this.picked() || (albums.find((a) => a.isDefault) ?? albums[0])?.mountPointId || '';
  });
  protected readonly noneText = computed(() => {
    const { kind } = this.request().target;
    return kind === 'message' || kind === 'chat'
      ? 'No photo albums are available for this chat.'
      : 'No document stores are available.';
  });

  protected readonly caption = signal('');
  protected readonly saving = signal(false);
  private readonly saveError = signal<string | null>(null);
  protected readonly error = computed(() => this.saveError() ?? this.albums.error()?.message ?? null);

  protected srcOf(filepath: string): string {
    return filepath.startsWith('/') ? filepath : `/${filepath}`;
  }

  protected nameOf(option: AlbumOption): string {
    return option.kind === 'character' && option.isUserCharacter ? `${option.name} (you)` : option.name;
  }

  protected async save(): Promise<void> {
    const image = this.chosen();
    const mountPointId = this.albumId();
    if (!image || !mountPointId) return;
    this.saving.set(true);
    this.saveError.set(null);
    const { target, saved, close } = this.request();
    try {
      const body = await apiFetch<{ data?: { mountPoint?: string; relativePath?: string }; mountPoint?: string; relativePath?: string }>(
        saveUrl(target),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId: image.id, mountPointId, caption: this.caption().trim() || undefined }),
        },
      );
      saved?.({
        mountPoint: body.data?.mountPoint ?? body.mountPoint ?? '',
        relativePath: body.data?.relativePath ?? body.relativePath ?? '',
      });
      close();
    } catch (err) {
      this.saveError.set(this.refusal(err));
    } finally {
      this.saving.set(false);
    }
  }

  private refusal(err: unknown): string {
    if (!(err instanceof ApiFetchError)) return getErrorMessage(err);
    const body = (err.info ?? {}) as { code?: string; keptAt?: string };
    // The album already holds these bytes: an answer, not a failure. The code
    // says so and not the status: a store that refuses the save is a 409 too,
    // and nothing was kept.
    if (body.code === 'ALREADY_SAVED') {
      return body.keptAt
        ? `That picture is already in this album — it was filed there on ${new Date(body.keptAt).toLocaleDateString()}.`
        : 'That picture is already in this album.';
    }
    return errorSentence(body) ?? `Save failed (${err.status})`;
  }
}
