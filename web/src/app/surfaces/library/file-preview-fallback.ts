import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { formatFileDate, getFileIcon, getFileTypeLabel, type FileInfo } from '@/lib/library/preview-file';
import { formatBytes } from '@/lib/utils/format-bytes';

/** What is known of a file no viewer opens, and its download: the port of `FilePreviewFallback`. */
@Component({
  selector: 'qt-file-preview-fallback',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex flex-col items-center justify-center w-full h-full min-h-[300px] text-center p-8">
      <div class="text-7xl mb-4">{{ icon() }}</div>
      <h3 class="text-xl font-semibold mb-2 break-all max-w-md">{{ name() }}</h3>
      <div class="qt-text-secondary space-y-1 mb-6">
        <p>{{ typeLabel() }}</p>
        <p>{{ size() }}</p>
        <p>Added {{ added() }}</p>
      </div>
      <p class="qt-text-secondary mb-4">Preview not available for this file type</p>
      <a [href]="fileUrl()" [attr.download]="name()" class="qt-button qt-button-primary">Download File</a>
    </div>
  `,
})
export class FilePreviewFallback {
  readonly file = input.required<FileInfo>();
  readonly fileUrl = input.required<string>();

  protected readonly name = computed(() => this.file().originalFilename || this.file().filename);
  protected readonly icon = computed(() => getFileIcon(this.file().mimeType));
  protected readonly typeLabel = computed(() => getFileTypeLabel(this.file().mimeType));
  protected readonly size = computed(() => formatBytes(this.file().size));
  protected readonly added = computed(() => formatFileDate(this.file().createdAt));
}
