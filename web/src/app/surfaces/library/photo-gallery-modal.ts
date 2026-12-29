import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { downloadGalleryEntry } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';

import { injectChatGallery, type ChatGalleryEntry, type ChatGallerySource } from '../../data/chat-gallery';
import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { DeletedImagePlaceholder } from './deleted-image-placeholder';
import { imageNavigation } from './image-navigation';
import { StoredFileDelete, onlyInChat } from './stored-file-delete';
import { UncensoredBadge } from './uncensored-badge';

const THUMBNAIL_SIZES = [80, 100, 120, 150, 180, 200];
const DEFAULT_THUMBNAIL_INDEX = 2;

/** Chip labels, in the order the chips are shown. */
const SOURCES: ReadonlyArray<{ source: ChatGallerySource; label: string }> = [
  { source: 'story-background', label: 'Backgrounds' },
  { source: 'avatar', label: 'Avatars' },
  { source: 'portrait', label: 'Portraits' },
  { source: 'generated', label: 'Generated' },
  { source: 'attachment', label: 'Attached' },
  { source: 'kept', label: 'Kept' },
  { source: 'inline', label: 'Inline' },
];

/** What the enlarged view of a chat's picture is given (lane L7). */
export interface GalleryPictureContext {
  $implicit: ChatGalleryEntry;
  hasPrevious: boolean;
  hasNext: boolean;
  previous: () => void;
  next: () => void;
  close: () => void;
  /** Delete the picture; offer it only when `entry.deletable`. */
  remove: () => void;
  /** Open the save dialog on this picture. */
  save: () => void;
  /** Go to the message it hangs beneath, closing the gallery. */
  jump: (messageId: string) => void;
}

/** What the save dialog is given (`SaveImageDialog`, lane L3). */
export interface GallerySaveContext {
  $implicit: ChatGalleryEntry;
  close: () => void;
  /** It was saved to this album. */
  saved: (mountPointName: string) => void;
}

/**
 * The chat gallery: every image in one conversation, whatever produced it,
 * filtered by where it came from.
 *
 * The enlarged view and the save dialog are other lanes' components, handed in
 * as templates: `pictureView` ({@link GalleryPictureContext}) and `saveDialog`
 * ({@link GallerySaveContext}).
 *
 * @example
 * <qt-photo-gallery-modal [open]="open()" [chatId]="id()" [pictureView]="view" [saveDialog]="save" (closed)="open.set(false)" />
 * <ng-template #view let-entry let-close="close"><!-- the enlarged picture --></ng-template>
 */
@Component({
  selector: 'qt-photo-gallery-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeletedImagePlaceholder, Icon, Modal, ModalTitle, NgTemplateOutlet, UncensoredBadge],
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <qt-modal
        [headerless]="true"
        maxWidth="full"
        dialogClass="!max-w-[90cqw] min-w-[300px]"
        bodyClass="flex flex-col flex-1 min-h-0"
        [closeOnEscape]="!childOpen()"
        (closed)="closed.emit()"
      >
        <div class="qt-dialog-header border-b qt-border-default">
          <qt-modal-title titleClass="qt-heading-4 qt-text">Chat Photos</qt-modal-title>
          <div class="flex items-center gap-2">
            <button type="button" class="p-2 qt-text-secondary hover:qt-text disabled:opacity-30 disabled:cursor-not-allowed" title="Smaller thumbnails" aria-label="Smaller thumbnails" [disabled]="sizeIndex() === 0" (click)="resize(-1)"><qt-icon name="zoom-out" class="w-5 h-5" /></button>
            <button type="button" class="p-2 qt-text-secondary hover:qt-text disabled:opacity-30 disabled:cursor-not-allowed" title="Larger thumbnails" aria-label="Larger thumbnails" [disabled]="sizeIndex() === largest" (click)="resize(1)"><qt-icon name="zoom-in" class="w-5 h-5" /></button>
            <button type="button" class="p-2 qt-text-secondary hover:qt-text" title="Close" aria-label="Close" (click)="closed.emit()"><qt-icon name="close" class="w-5 h-5" /></button>
          </div>
        </div>

        @if (chips().length > 1) {
          <div class="qt-tab-group px-4 pt-3" role="group" aria-label="Filter by where the picture came from">
            <button type="button" class="qt-tab" [class.qt-tab-active]="filter() === 'all'" [attr.aria-pressed]="filter() === 'all'" (click)="filter.set('all')">All ({{ gallery.total() }})</button>
            @for (chip of chips(); track chip.source) {
              <button type="button" class="qt-tab" [class.qt-tab-active]="filter() === chip.source" [attr.aria-pressed]="filter() === chip.source" (click)="filter.set(chip.source)">{{ chip.label }} ({{ chip.count }})</button>
            }
          </div>
        }

        <div class="flex-1 overflow-y-auto p-4">
          @if (gallery.query.isLoading()) {
            <div class="qt-loading-state py-12"><p class="qt-text-secondary">Loading images...</p></div>
          } @else if (entries().length === 0) {
            <div class="qt-loading-state py-12"><p class="qt-text-secondary">{{ emptyText() }}</p></div>
          } @else {
            <div class="flex flex-wrap gap-2 justify-center" [style.max-width.px]="gridWidth()">
              @for (entry of entries(); track entry.id) {
                @if (missing().has(entry.id)) {
                  <div class="relative rounded overflow-hidden" [style.width.px]="size()" [style.height.px]="size()">
                    <qt-deleted-image-placeholder [imageId]="entry.id" [filename]="entry.filename" [src]="entry.url" placeholderClass="w-full h-full absolute inset-0 !p-2" (cleanedUp)="gallery.invalidate()" (retried)="unmarkMissing(entry.id)" />
                  </div>
                } @else {
                  <div class="relative group rounded overflow-hidden" [style.width.px]="size()" [style.height.px]="size()">
                    <button
                      type="button"
                      class="relative w-full h-full overflow-hidden rounded hover:ring-2 hover:qt-focus-ring focus:ring-2 qt-focus-ring focus:outline-none transition-all"
                      [attr.title]="entry.filename"
                      (click)="selectedIndex.set($index)"
                    >
                      <img [src]="entry.url" [alt]="entry.filename" class="w-full h-full object-cover" (error)="markMissing(entry.id)" />
                      @if (entry.isCurrent || entry.generationModeration) {
                        <span class="absolute top-1 left-1 flex flex-col items-start gap-1">
                          @if (entry.isCurrent) {
                            <span class="qt-bg-success qt-text-on-success text-xs px-1.5 py-0.5 rounded font-medium">current</span>
                          }
                          <qt-uncensored-badge [moderation]="entry.generationModeration" />
                        </span>
                      }
                    </button>
                    <div class="absolute bottom-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                      <button type="button" [class]="tileButton + ' hover:qt-bg-primary hover:qt-text-on-primary'" title="Save to a photo album" aria-label="Save to a photo album" (click)="savingId.set(entry.id)"><qt-icon name="bookmark" class="w-4 h-4" /></button>
                      <button type="button" [class]="tileButton + ' hover:qt-bg-primary hover:qt-text-on-primary'" title="Download image" aria-label="Download image" (click)="download(entry)"><qt-icon name="download" class="w-4 h-4" /></button>
                      @if (entry.deletable) {
                        <button type="button" [class]="tileButton + ' hover:qt-bg-destructive hover:qt-text-on-destructive'" title="Delete image" aria-label="Delete image" (click)="remove(entry)"><qt-icon name="trash" class="w-4 h-4" /></button>
                      }
                    </div>
                  </div>
                }
              }
            </div>
          }
        </div>
      </qt-modal>

      @if (picture(); as context) {
        @if (pictureView(); as template) {
          <ng-container [ngTemplateOutlet]="template" [ngTemplateOutletContext]="context" />
        }
      }
      @if (saving(); as context) {
        @if (saveDialog(); as template) {
          <ng-container [ngTemplateOutlet]="template" [ngTemplateOutletContext]="context" />
        }
      }
    }
  `,
})
export class PhotoGalleryModal {
  readonly open = input.required<boolean>();
  readonly chatId = input.required<string>();
  readonly pictureView = input<TemplateRef<GalleryPictureContext>>();
  readonly saveDialog = input<TemplateRef<GallerySaveContext>>();

  readonly closed = output<void>();
  /** A picture the chat owned was deleted; carries its link id. */
  readonly imageDeleted = output<string>();
  /** Scroll the transcript to this message. */
  readonly messageChosen = output<string>();

  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly deletes = inject(StoredFileDelete);
  protected readonly gallery = injectChatGallery(this.chatId, () => ({ enabled: this.open() }));

  protected readonly tileButton = 'p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary transition-colors';
  protected readonly largest = THUMBNAIL_SIZES.length - 1;
  protected readonly sizeIndex = signal(DEFAULT_THUMBNAIL_INDEX);
  protected readonly size = computed(() => THUMBNAIL_SIZES[this.sizeIndex()]);
  // Each opening starts at rest, and tries every picture again.
  protected readonly missing = linkedSignal<boolean, ReadonlySet<string>>({ source: this.open, computation: () => new Set() });
  protected readonly selectedIndex = linkedSignal<boolean, number>({ source: this.open, computation: () => -1 });
  protected readonly filter = linkedSignal<boolean, ChatGallerySource | 'all'>({ source: this.open, computation: () => 'all' });
  protected readonly savingId = linkedSignal<boolean, string | null>({ source: this.open, computation: () => null });

  protected readonly entries = computed(() => {
    const filter = this.filter();
    return filter === 'all' ? this.gallery.entries() : this.gallery.entries().filter((entry) => entry.source === filter);
  });
  /** One kind of picture is not a filter: it is the whole gallery. */
  protected readonly chips = computed(() =>
    SOURCES.map((chip) => ({ ...chip, count: this.gallery.counts()[chip.source] ?? 0 })).filter((chip) => chip.count > 0),
  );
  protected readonly emptyText = computed(() => {
    const chosen = SOURCES.find((chip) => chip.source === this.filter());
    return chosen ? `No ${chosen.label.toLowerCase()} in this chat` : 'No photos in this chat';
  });
  protected readonly gridWidth = computed(() => {
    const step = this.size() + 8;
    return Math.min(this.entries().length || 1, Math.floor(800 / step) || 1) * step;
  });
  /** The enlarged view or the save dialog is up: Escape is its, not the grid's. */
  protected readonly childOpen = computed(() => this.selectedIndex() !== -1 || this.savingId() !== null);

  protected readonly picture = computed((): GalleryPictureContext | null => {
    const index = this.selectedIndex();
    const entry = this.entries()[index];
    if (!entry) return null;
    return {
      $implicit: entry,
      hasPrevious: index > 0,
      hasNext: index < this.entries().length - 1,
      previous: () => this.selectedIndex.set(index - 1),
      next: () => this.selectedIndex.set(index + 1),
      close: () => this.selectedIndex.set(-1),
      remove: () => void this.remove(entry),
      save: () => this.savingId.set(entry.id),
      jump: (messageId) => {
        this.messageChosen.emit(messageId);
        this.selectedIndex.set(-1);
        this.closed.emit();
      },
    };
  });
  protected readonly saving = computed((): GallerySaveContext | null => {
    const entry = this.gallery.entries().find((candidate) => candidate.id === this.savingId());
    if (!entry) return null;
    return {
      $implicit: entry,
      close: () => this.savingId.set(null),
      saved: (mountPointName) => {
        this.toasts.success(`Saved to ${mountPointName}`);
        this.gallery.invalidate();
      },
    };
  });

  constructor() {
    // The page's scroll lock; Escape is the shell's.
    imageNavigation({ open: this.open, onClose: () => {}, handleEscape: () => false });
  }

  protected resize(by: 1 | -1): void {
    this.sizeIndex.update((index) => Math.min(this.largest, Math.max(0, index + by)));
  }

  protected markMissing(id: string): void {
    this.missing.update((ids) => new Set(ids).add(id));
  }

  protected unmarkMissing(id: string): void {
    this.missing.update((ids) => new Set([...ids].filter((other) => other !== id)));
  }

  protected async download(entry: ChatGalleryEntry): Promise<void> {
    try {
      await downloadGalleryEntry(entry);
    } catch (error) {
      console.error('Failed to download image:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download image');
    }
  }

  protected async remove(entry: ChatGalleryEntry): Promise<void> {
    // Offered only where the chat owns the record.
    if (!entry.deletable) return;
    const confirmed = await this.dialogs.confirm({
      body: 'Permanently delete this photo? This cannot be undone.',
      confirmLabel: 'Delete photo',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      // A picture attached in this chat is taken off its messages without a
      // second question; one used elsewhere too is listed first.
      const outcome = await this.deletes.request(`/api/v1/chat-files/${entry.id}`, entry.filename, { expectedUses: onlyInChat(this.chatId()), chatId: this.chatId() ?? undefined });
      if (outcome === 'kept') return;
      this.toasts.success('Image deleted');
      this.selectedIndex.set(-1);
      this.gallery.invalidate();
      this.imageDeleted.emit(entry.id);
    } catch (error) {
      console.error('Failed to delete image:', { error: getErrorMessage(error) });
      this.toasts.error(getErrorMessage(error, 'Failed to delete image'));
    }
  }
}
