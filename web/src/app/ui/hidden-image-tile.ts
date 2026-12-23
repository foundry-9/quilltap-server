import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { Icon } from './icon';

/**
 * Stand-in for an image thumbnail while images are hidden (`IMAGES_HIDDEN`,
 * `ui/avatar.ts`): the port of `HiddenImageTile`
 * (`components/quick-hide/images-hidden-context.tsx`). Fills its parent box,
 * so it drops into the same sized container the `<img>` occupied.
 *
 * @example
 * <qt-hidden-image-tile [label]="entry().fileName" tileClass="rounded" />
 */
@Component({
  selector: 'qt-hidden-image-tile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <span
      class="w-full h-full flex items-center justify-center qt-bg-muted qt-text-secondary"
      [class]="tileClass()"
      [attr.title]="words()"
      role="img"
      [attr.aria-label]="words()"
    >
      <qt-icon name="eye-off" class="w-6 h-6" />
    </span>
  `,
})
export class HiddenImageTile {
  /** What the hidden picture is called. */
  readonly label = input<string>();
  /** Extra classes for the tile. */
  readonly tileClass = input('');

  protected readonly words = computed(() => (this.label() ? `Image hidden: ${this.label()}` : 'Image hidden'));
}
