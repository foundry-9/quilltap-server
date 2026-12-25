import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, inject, input, output, signal } from '@angular/core';

import { Icon, type IconName } from '../../ui/icon';
import { ShareService } from '../../ui/share';
import { DeletedImagePlaceholder } from './deleted-image-placeholder';
import { imageNavigation } from './image-navigation';
import { KeepsViewerOpen, WindowLayer } from './window-layer';

/** One of the caller's round buttons. */
export interface FullScreenImageAction {
  icon: IconName;
  /** Tooltip and accessible name. */
  label: string;
  run: () => void;
  disabled?: boolean;
}

/** Marks the viewer's bottom-centre caption: `<ng-container qtViewerCaption>…</ng-container>`. */
@Directive({ selector: '[qtViewerCaption]' })
export class ViewerCaption {}

/** Marks the viewer's bottom-right slot, conventionally a destructive button; hidden while the picture is missing. */
@Directive({ selector: '[qtViewerCorner]' })
export class ViewerCorner {}

const ROUND_BUTTON =
  'p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors cursor-pointer disabled:opacity-50';
const ARROW_BUTTON =
  'absolute top-1/2 -translate-y-1/2 p-3 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors z-10 cursor-pointer';

/**
 * The frame every "look at this picture properly" view shares. A blurred
 * overlay over the whole window, the picture as large as it will go, round
 * buttons top-right, optional previous and next arrows, a caption at the foot,
 * and an optional button bottom-right.
 *
 * The frame knows nothing of where a picture came from. The caller supplies
 * the buttons (Save, Download, Copy) and the caption; the frame supplies
 * Close, Share (wherever the platform can), Escape and the arrow keys, the
 * scroll lock, and `qt-deleted-image-placeholder` when the picture does not load.
 *
 * @example
 * <qt-full-screen-image-viewer
 *   [src]="picture.url" [alt]="picture.name" [imageId]="picture.id" [filename]="picture.name"
 *   [actions]="actions()" [hasPrevious]="index() > 0" (previous)="step(-1)" (closed)="open.set(false)"
 * >
 *   <ng-container qtViewerCaption>{{ picture.name }}</ng-container>
 * </qt-full-screen-image-viewer>
 */
@Component({
  selector: 'qt-full-screen-image-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeletedImagePlaceholder, Icon, KeepsViewerOpen, WindowLayer],
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <div
        class="fixed inset-0 flex items-center justify-center qt-bg-overlay backdrop-blur-sm"
        [class]="zIndexClass()"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="alt()"
        qtWindowLayer
        (dismissed)="closed.emit()"
      >
        @if (hasPrevious()) {
          <button type="button" [class]="arrowButton + ' left-4'" title="Previous image (Left Arrow)" aria-label="Previous image (Left Arrow)" (click)="previous.emit()">
            <qt-icon name="chevron-left" class="w-8 h-8" />
          </button>
        }
        @if (hasNext()) {
          <button type="button" [class]="arrowButton + ' right-4'" title="Next image (Right Arrow)" aria-label="Next image (Right Arrow)" (click)="next.emit()">
            <qt-icon name="chevron-right" class="w-8 h-8" />
          </button>
        }

        <div class="absolute top-4 right-4 flex gap-2 z-10">
          @if (!missing()) {
            @for (action of actions(); track action.label) {
              <button
                type="button"
                [class]="roundButton"
                [disabled]="!!action.disabled"
                [attr.title]="action.label"
                [attr.aria-label]="action.label"
                (click)="action.run()"
              >
                <qt-icon [name]="action.icon" class="w-6 h-6" />
              </button>
            }
            @if (share.canShareFile(filename())) {
              <button #shareButton type="button" [class]="roundButton" title="Share…" aria-label="Share" (click)="sharePicture(shareButton)">
                <qt-icon name="share" class="w-6 h-6" />
              </button>
            }
          }
          <button type="button" [class]="roundButton" title="Close (Escape)" aria-label="Close" (click)="closed.emit()">
            <qt-icon name="close" class="w-6 h-6" />
          </button>
        </div>

        @if (!missing() && corner()) {
          <div class="absolute bottom-4 right-4 z-10"><ng-content select="[qtViewerCorner]" /></div>
        }

        <div class="relative max-w-[90vw] max-h-[90vh] flex items-center justify-center" qtKeepsViewerOpen>
          @if (missing()) {
            <qt-deleted-image-placeholder
              [imageId]="imageId()"
              [filename]="filename()"
              [src]="src()"
              [remove]="missingCleanup()"
              [width]="600"
              [height]="400"
              (cleanedUp)="closed.emit()"
              (retried)="missingSrc.set(null)"
            />
          } @else {
            <img
              [src]="src()"
              [alt]="alt()"
              class="max-w-full max-h-[90vh] w-auto h-auto object-contain"
              (error)="missingSrc.set(src())"
            />
          }
        </div>

        @if (caption()) {
          <div
            class="absolute bottom-4 left-1/2 -translate-x-1/2 qt-text-overlay-muted text-sm qt-bg-overlay-caption px-3 py-1 rounded text-center"
            qtKeepsViewerOpen
          >
            <ng-content select="[qtViewerCaption]" />
          </div>
        }
      </div>
    }
  `,
})
export class FullScreenImageViewer {
  readonly open = input(true);
  readonly src = input.required<string>();
  readonly alt = input.required<string>();
  /** The id handed to the missing-image placeholder's clean-up. */
  readonly imageId = input.required<string>();
  /** The name the missing-image placeholder shows, and the picture is shared under. */
  readonly filename = input.required<string>();
  /**
   * How the missing-image placeholder's Remove clears the dangling reference.
   * The generic `DELETE /api/v1/images/{imageId}` by default; a picture owned
   * by a record passes that record's own removal (bug 194). The viewer closes
   * after it, unless it answers `'kept'`.
   */
  readonly missingCleanup = input<(() => Promise<'deleted' | 'kept' | void>) | undefined>();
  /** Buttons before Share and Close, left to right; hidden while the picture is missing. Share is the frame's own. */
  readonly actions = input<readonly FullScreenImageAction[]>([]);
  /** Whether to offer the arrow (and the key) to the previous picture. */
  readonly hasPrevious = input(false);
  /** Whether to offer the arrow (and the key) to the next picture. */
  readonly hasNext = input(false);
  /** While false, keys are not handled: a dialog opened from this viewer is up, and Escape is its. */
  readonly keyboardActive = input(true);
  /** The overlay's z-index class; the dialog layer by default. */
  readonly zIndexClass = input('z-[60]');

  readonly closed = output<void>();
  readonly previous = output<void>();
  readonly next = output<void>();

  protected readonly share = inject(ShareService);
  protected readonly roundButton = ROUND_BUTTON;
  protected readonly arrowButton = ARROW_BUTTON;
  protected readonly caption = contentChild(ViewerCaption);
  protected readonly corner = contentChild(ViewerCorner);

  /** Held by address, so walking to the next picture clears a previous miss. */
  protected readonly missingSrc = signal<string | null>(null);
  protected readonly missing = computed(() => this.missingSrc() === this.src());

  constructor() {
    imageNavigation({
      open: this.open,
      onClose: () => this.closed.emit(),
      onPrevious: () => this.previous.emit(),
      hasPrevious: () => this.keyboardActive() && this.hasPrevious(),
      onNext: () => this.next.emit(),
      hasNext: () => this.keyboardActive() && this.hasNext(),
      handleEscape: this.keyboardActive,
    });
  }

  protected sharePicture(button: Element): void {
    void this.share.shareFile({ url: this.src(), filename: this.filename(), title: this.alt() }, button);
  }
}
