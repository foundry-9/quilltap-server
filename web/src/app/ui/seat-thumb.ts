import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { IMAGES_HIDDEN } from './avatar';

/**
 * A seat's round thumbnail in a picker of seats: the port of `SeatThumb`
 * (`components/chat/SeatThumb.tsx`). With no picture, or with pictures hidden,
 * it is a plain disc of the same size.
 */
@Component({
  selector: 'qt-seat-thumb',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (avatarUrl() && !imagesHidden()) {
      <img [src]="avatarUrl()" alt="" class="rounded-full object-cover flex-shrink-0" [class]="sizeClass()" />
    } @else {
      <div class="rounded-full qt-bg-secondary flex-shrink-0" [class]="sizeClass()"></div>
    }
  `,
})
export class SeatThumb {
  readonly avatarUrl = input<string | null>();
  /** Width and height, such as `w-6 h-6`. */
  readonly sizeClass = input.required<string>();
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
}
