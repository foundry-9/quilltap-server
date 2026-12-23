import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Icon } from '../../ui/icon';

const ROUND_BUTTON = 'p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors';
const ARROW_BUTTON =
  'absolute top-1/2 -translate-y-1/2 p-3 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors z-10';

/**
 * The picture detail viewer's arrows and round buttons: the port of
 * `ImageActions` (`components/images/image-detail/ImageActions.tsx`).
 */
@Component({
  selector: 'qt-image-detail-controls',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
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
      <button type="button" [class]="roundButton" title="Download" aria-label="Download" (click)="download.emit()">
        <qt-icon name="download" class="w-6 h-6" />
      </button>
      <button type="button" [class]="roundButton" title="Copy to clipboard" aria-label="Copy to clipboard" (click)="copy.emit()">
        <qt-icon name="copy" class="w-6 h-6" />
      </button>
      @if (shareable()) {
        <button #shareButton type="button" [class]="roundButton" title="Share…" aria-label="Share" (click)="share.emit(shareButton)">
          <qt-icon name="share" class="w-6 h-6" />
        </button>
      }
      <button
        type="button"
        [class]="roundButton + ' disabled:opacity-50'"
        [disabled]="saving()"
        [attr.title]="saving() ? 'Saving…' : 'Save to my gallery'"
        [attr.aria-label]="saving() ? 'Saving…' : 'Save to my gallery'"
        (click)="save.emit()"
      >
        <qt-icon name="bookmark" class="w-6 h-6" />
      </button>
      <button type="button" [class]="roundButton" title="Close (Escape)" aria-label="Close (Escape)" (click)="closed.emit()">
        <qt-icon name="close" class="w-6 h-6" />
      </button>
    </div>
  `,
})
export class ImageDetailControls {
  readonly hasPrevious = input(false);
  readonly hasNext = input(false);
  /** Whether the picture can go to the share sheet here; the button is hidden otherwise. */
  readonly shareable = input(false);
  readonly saving = input(false);

  readonly previous = output<void>();
  readonly next = output<void>();
  readonly download = output<void>();
  // eslint-disable-next-line @angular-eslint/no-output-native -- the picture's Copy button; no clipboard event reaches this host
  readonly copy = output<void>();
  /** Carries the pressed button, which the share menu opens under. */
  readonly share = output<Element>();
  readonly save = output<void>();
  readonly closed = output<void>();

  protected readonly roundButton = ROUND_BUTTON;
  protected readonly arrowButton = ARROW_BUTTON;
}
