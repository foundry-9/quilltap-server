import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import type { ThemePreviewImage } from '@/lib/themes/types';

/** A checkerboard behind the picture, so a transparent one reads clearly. */
const CHECKER_STYLE = {
  'background-image':
    'linear-gradient(45deg, rgba(128,128,128,0.18) 25%, transparent 25%), ' +
    'linear-gradient(-45deg, rgba(128,128,128,0.18) 25%, transparent 25%), ' +
    'linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.18) 75%), ' +
    'linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.18) 75%)',
  'background-size': '16px 16px',
  'background-position': '0 0, 0 8px, 8px -8px, -8px 0px',
};

/**
 * One of a theme's bundled pictures; it hides itself if the picture fails to
 * load. The port of `GalleryCell`
 * (`components/settings/appearance/components/ThemePreviewModal.tsx`).
 */
@Component({
  selector: 'qt-theme-gallery-cell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (!broken()) {
      <div class="rounded-lg border qt-border-default overflow-hidden">
        <div class="aspect-video flex items-center justify-center" [style]="checker">
          <img
            loading="lazy"
            class="max-w-full max-h-full object-contain"
            [src]="image().src"
            [alt]="image().name"
            (error)="broken.set(true)"
          />
        </div>
        <div class="p-2 flex items-center justify-between gap-2">
          <span class="qt-text-small truncate" [attr.title]="image().name">{{ image().name }}</span>
          <span class="qt-badge-secondary shrink-0">{{ image().kind }}</span>
        </div>
      </div>
    }
  `,
})
export class ThemeGalleryCell {
  readonly image = input.required<ThemePreviewImage>();

  protected readonly broken = signal(false);
  protected readonly checker = CHECKER_STYLE;
}
