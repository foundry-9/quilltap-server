import { ChangeDetectionStrategy, Component, input, linkedSignal } from '@angular/core';

import type { FileInfo } from '@/lib/library/preview-file';

/** A picture in the file viewer: the port of `FilePreviewImage` (`components/files/FilePreview/FilePreviewImage.tsx`). */
@Component({
  selector: 'qt-file-preview-image',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex items-center justify-center w-full h-full min-h-[300px]">
      @if (state() === 'loading') {
        <div class="absolute inset-0 flex items-center justify-center">
          <div class="animate-pulse qt-text-secondary">Loading image...</div>
        </div>
      }
      @if (state() === 'failed') {
        <div class="text-center qt-text-secondary">
          <div class="text-4xl mb-2">🖼️</div>
          <p>Failed to load image</p>
        </div>
      } @else {
        <img
          [src]="fileUrl()"
          [alt]="file().originalFilename || file().filename || 'Image'"
          class="max-w-full max-h-[70cqh] object-contain transition-opacity duration-200"
          [class]="state() === 'loading' ? 'opacity-0' : 'opacity-100'"
          (load)="state.set('shown')"
          (error)="fail()"
        />
      }
    </div>
  `,
})
export class FilePreviewImage {
  readonly file = input.required<FileInfo>();
  readonly fileUrl = input.required<string>();

  protected readonly state = linkedSignal<string, 'loading' | 'shown' | 'failed'>({
    source: this.fileUrl,
    computation: () => 'loading',
  });

  protected fail(): void {
    this.state.set('failed');
    console.warn('[FilePreviewImage] Image load failed', { fileId: this.file().id });
  }
}
