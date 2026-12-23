import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { normalizePath } from '@/lib/ui/salon/tool-message';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { HiddenImageTile } from '../../ui/hidden-image-tile';
import { Icon } from '../../ui/icon';

/** A tool result's picture as an 80-pixel thumbnail that opens the viewer (`ToolThumbnail` in React). */
@Component({
  selector: 'qt-tool-thumbnail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HiddenImageTile, Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="relative group/thumb overflow-hidden rounded cursor-pointer block"
      (click)="opened.emit({ src: src(), filename: picture().filename, fileId: picture().id })"
    >
      <div class="relative w-20 h-20 qt-bg-muted">
        @if (imagesHidden()) {
          <qt-hidden-image-tile [label]="picture().filename" />
        } @else {
          <img [src]="src()" [alt]="picture().filename" class="w-full h-full object-cover" (error)="lost.emit(picture().id)" />
        }
      </div>
      <div class="absolute inset-0 qt-bg-overlay-none group-hover/thumb:qt-bg-overlay-light transition-colors flex items-center justify-center">
        <qt-icon name="zoom-in" class="w-6 h-6 qt-text-overlay opacity-0 group-hover/thumb:opacity-100 transition-opacity drop-shadow-lg" />
      </div>
    </button>
  `,
})
export class ToolThumbnail {
  readonly picture = input.required<{ id: string; filename: string; filepath: string }>();
  readonly opened = output<{ src: string; filename: string; fileId: string }>();
  /** The picture's file is gone: its id. */
  readonly lost = output<string>();

  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly src = computed(() => normalizePath(this.picture().filepath));
}
