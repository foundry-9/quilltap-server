import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { DocumentViewTarget } from '@/lib/folder-browser/document-actions';

import { Icon } from '../../ui/icon';
import { ShareService } from '../../ui/share';
import { DocumentDownload, DocumentViewer, documentShareRequest, type ViewableEntry } from '../library/document-viewer';

/**
 * An open document that Document Mode only shows: an image, a PDF, a `.docx`,
 * any other store file that is not text. The port of `DocumentViewerPane`
 * (`components/chat/DocumentViewerPane.tsx`). The header matches the editor's,
 * a ribbon says it is read-only, and the body is the Library's viewer, which
 * reads the bytes from the store itself. Nothing here writes.
 */
@Component({
  selector: 'qt-document-viewer-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentViewer, Icon],
  host: { class: 'flex flex-col h-full' },
  template: `
    <div class="qt-doc-header">
      <span class="qt-doc-badge">Document</span>
      <span class="qt-doc-title" [title]="viewer().relativePath">{{ displayTitle() }}</span>
      <div class="flex items-center gap-1">
        <button type="button" class="qt-doc-header-button" title="Download" aria-label="Download document" (click)="downloads.download(entry())">
          <qt-icon name="download" class="w-4 h-4" />
        </button>
        @if (share.canShareFile(entry().fileName, entry().originalMimeType)) {
          <button #shareButton type="button" class="qt-doc-header-button" title="Share…" aria-label="Share document" (click)="shareFile(shareButton)">
            <qt-icon name="share" class="w-4 h-4" />
          </button>
        }
        <button type="button" class="qt-doc-header-button" title="Close document" aria-label="Close document" (click)="closeAsked.emit()">
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </div>
    </div>
    <div class="qt-doc-uri-row" role="note">
      <span class="qt-doc-uri-label">Read-only</span>
      <span class="qt-doc-uri-value">View only — this kind of file cannot be edited here.</span>
    </div>
    <div class="flex-1 min-h-0 overflow-auto relative">
      @for (shown of [entry()]; track shown.id) {
        <qt-document-viewer [entry]="shown" />
      }
    </div>
  `,
})
export class DocumentViewerPane {
  readonly displayTitle = input.required<string>();
  readonly viewer = input.required<DocumentViewTarget>();
  readonly closeAsked = output<void>();

  protected readonly share = inject(ShareService);
  protected readonly downloads = inject(DocumentDownload);
  protected readonly entry = computed<ViewableEntry>(() => {
    const viewer = this.viewer();
    return {
      id: `${viewer.mountPointId}:${viewer.relativePath}`,
      mountPointId: viewer.mountPointId,
      relativePath: viewer.relativePath,
      fileName: viewer.fileName,
      fileType: viewer.fileType as ViewableEntry['fileType'],
      fileSizeBytes: viewer.fileSizeBytes,
      originalMimeType: viewer.originalMimeType,
      description: '',
      createdAt: viewer.updatedAt,
      updatedAt: viewer.updatedAt,
    };
  });

  protected shareFile(button: Element): void {
    void this.share.shareFile(documentShareRequest(this.entry()), button);
  }
}
