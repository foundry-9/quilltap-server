import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { downloadFetchedFile } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import type { LibraryEntry, PhotoDetail } from '@/lib/library/source';

import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import { ShareService } from '../../ui/share';
import { ToastService } from '../../ui/toast.service';
import { UncensoredBadge } from './uncensored-badge';

/**
 * My Photos' detail card: a picture opened from the roll-up with its caption,
 * original prompt, tags, every place its content is linked and its identity.
 * The port of `PhotoDetailModal` (`components/library/PhotoDetailModal.tsx`).
 * Its Delete is the Library's own, offered only where the store allows it.
 */
@Component({
  selector: 'qt-photo-detail-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalTitle, UncensoredBadge],
  host: { class: 'contents' },
  template: `
    @let photo = entry().photo;
    <qt-modal [headerless]="true" maxWidth="5xl" dialogClass="overflow-hidden" bodyClass="" (closed)="closed.emit()">
      <header class="flex items-start justify-between gap-4 border-b qt-border-default/60 px-6 py-4">
        <div class="min-w-0">
          <qt-modal-title titleClass="qt-heading-3 truncate">{{ title() }}</qt-modal-title>
          <p class="qt-text-xs mt-1">Saved {{ savedAt() }}</p>
        </div>
        <div class="flex items-center gap-2">
          @if (hasPrevious()) {
            <button type="button" class="qt-button-secondary px-3 py-1" aria-label="Previous photo" (click)="previous.emit()"><qt-icon name="chevron-left" class="h-4 w-4" /></button>
          }
          @if (hasNext()) {
            <button type="button" class="qt-button-secondary px-3 py-1" aria-label="Next photo" (click)="next.emit()"><qt-icon name="chevron-right" class="h-4 w-4" /></button>
          }
          <button type="button" class="qt-button-secondary px-3 py-1" aria-label="Close" (click)="closed.emit()"><qt-icon name="close" class="h-4 w-4" /></button>
        </div>
      </header>
      <div class="grid max-h-[calc(90cqh-9rem)] gap-6 overflow-y-auto px-6 py-5 md:grid-cols-[minmax(0,1fr)_22rem]">
        <div class="relative flex items-start justify-center">
          <img [src]="url()" [alt]="title()" class="max-h-[70cqh] w-full rounded-xl object-contain qt-shadow-sm" />
          <qt-uncensored-badge [moderation]="entry().moderation" badgeClass="absolute left-2 top-2" />
        </div>
        <div class="space-y-5">
          @if (photo.generationPromptExcerpt) {
            <div>
              <h3 class="qt-text-overline mb-2">Original prompt</h3>
              <div class="space-y-1"><p class="qt-text-small leading-relaxed">{{ photo.generationPromptExcerpt }}</p></div>
            </div>
          }
          @if (photo.caption) {
            <div>
              <h3 class="qt-text-overline mb-2">Caption</h3>
              <div class="space-y-1"><p class="qt-text-small leading-relaxed">{{ photo.caption }}</p></div>
            </div>
          }
          @if (photo.tags.length > 0) {
            <div>
              <h3 class="qt-text-overline mb-2">Tags</h3>
              <div class="space-y-1">
                <div class="flex flex-wrap gap-1.5">
                  @for (tag of photo.tags; track tag) {
                    <span class="qt-badge qt-badge-secondary">{{ tag }}</span>
                  }
                </div>
              </div>
            </div>
          }
          <div>
            <h3 class="qt-text-overline mb-2">Linked in {{ photo.linkSummary.count }} {{ photo.linkSummary.count === 1 ? 'place' : 'places' }}</h3>
            <div class="space-y-1">
              <ul class="space-y-2">
                @for (linker of photo.linkSummary.linkers; track linker.linkId) {
                  <li class="qt-panel qt-border-default/50 qt-bg-muted/40 px-3 py-2 qt-text-small">
                    <div class="flex items-center justify-between gap-3">
                      <span class="truncate font-medium qt-text">{{ linker.linkedBy ?? linker.mountPointName }}</span>
                      <span class="qt-badge qt-badge-secondary whitespace-nowrap">{{ linker.mountStoreType === 'character' ? 'Vault' : 'Album' }}</span>
                    </div>
                    <p class="qt-text-mono mt-1 break-all">{{ linker.relativePath }}</p>
                  </li>
                }
              </ul>
            </div>
          </div>
          <div>
            <h3 class="qt-text-overline mb-2">Identity</h3>
            <div class="space-y-1">
              <p class="qt-text-mono break-all">sha256: {{ entry().sha256 }}</p>
              <p class="qt-text-mono break-all">linkId: {{ entry().id }}</p>
            </div>
          </div>
        </div>
      </div>
      <footer class="flex flex-wrap items-center justify-between gap-3 border-t qt-border-default/60 px-6 py-4">
        <div>
          @if (deletable()) {
            <button type="button" class="qt-button qt-button-secondary" (click)="deleteChosen.emit()">Delete</button>
          }
        </div>
        <div class="flex items-center gap-3">
          <button type="button" class="qt-button-secondary inline-flex items-center gap-2" [disabled]="downloading()" (click)="download()">
            <qt-icon name="download" class="h-4 w-4" />
            {{ downloading() ? 'Downloading…' : 'Download' }}
          </button>
          <button type="button" class="qt-button-secondary inline-flex items-center gap-2" title="Copy image to clipboard" (click)="copy()">
            <qt-icon name="copy" class="h-4 w-4" />
            Copy
          </button>
          @if (share.canShareFile(entry().fileName, mimeType())) {
            <button #shareButton type="button" class="qt-button-secondary inline-flex items-center gap-2" (click)="sharePhoto(shareButton)">
              <qt-icon name="share" class="h-4 w-4" />
              Share…
            </button>
          }
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Close</button>
        </div>
      </footer>
    </qt-modal>
  `,
})
export class PhotoDetailModal {
  /** A roll-up entry; its `photo` is what the card shows. */
  readonly entry = input.required<LibraryEntry & { photo: PhotoDetail }>();
  readonly deletable = input(false);
  readonly hasPrevious = input(false);
  readonly hasNext = input(false);

  readonly closed = output<void>();
  readonly deleteChosen = output<void>();
  readonly previous = output<void>();
  readonly next = output<void>();

  protected readonly share = inject(ShareService);
  private readonly toasts = inject(ToastService);
  protected readonly downloading = signal(false);
  protected readonly url = computed(() => buildMountFileRawUrl(this.entry().mountPointId, this.entry().relativePath));
  protected readonly mimeType = computed(() => this.entry().originalMimeType ?? 'image/webp');
  protected readonly title = computed(() => this.entry().photo.caption || this.entry().fileName);
  protected readonly savedAt = computed(() => new Date(this.entry().photo.keptAt).toLocaleString());

  protected async download(): Promise<void> {
    this.downloading.set(true);
    try {
      await downloadFetchedFile(this.url(), this.entry().fileName);
    } catch (error) {
      console.error('Failed to download photo:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download photo');
    } finally {
      this.downloading.set(false);
    }
  }

  protected async copy(): Promise<void> {
    try {
      await copyImageToClipboard(this.url());
      this.toasts.success('Image copied to clipboard');
    } catch (error) {
      console.error('Failed to copy photo to clipboard:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to copy image to clipboard');
    }
  }

  protected sharePhoto(button: Element): void {
    void this.share.shareFile({ url: this.url(), filename: this.entry().fileName, mimeType: this.mimeType() }, button);
  }
}
