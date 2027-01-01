import { ChangeDetectionStrategy, Component, Injectable, computed, inject, input, output } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { downloadFetchedFile } from '@/lib/download-utils';
import { buildMountFileItemUrl, buildMountFileRawUrl } from '@/lib/files/mount-file-url';
import { documentPreviewKind } from '@/lib/folder-browser/document-actions';
import { documentShareRequest, fileInfoOf, type ViewableEntry } from '@/lib/library/preview-file';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { Modal, ModalFooter } from '../../ui/modal';
import { ShareService } from '../../ui/share';
import { ToastService } from '../../ui/toast.service';
import { DiagramFileView } from './diagram-file-view';
import { FilePreviewDocx } from './file-preview-docx';
import { FilePreviewFallback } from './file-preview-fallback';
import { FilePreviewImage } from './file-preview-image';
import { FilePreviewPdf } from './file-preview-pdf';
import { FilePreviewText } from './file-preview-text';

export { documentShareRequest, type ViewableEntry } from '@/lib/library/preview-file';

/** Downloads a store file under its own name, saying so when it cannot (`downloadDocument`). */
@Injectable({ providedIn: 'root' })
export class DocumentDownload {
  private readonly toasts = inject(ToastService);

  async download(entry: Pick<ViewableEntry, 'mountPointId' | 'relativePath' | 'fileName'>): Promise<void> {
    try {
      await downloadFetchedFile(buildMountFileRawUrl(entry.mountPointId, entry.relativePath), entry.fileName);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The file would not download'));
    }
  }
}

/**
 * A document-store file read-only, in whichever viewer its kind takes. The body
 * alone, so the Salon's Document pane can host it; `qt-document-viewer-modal`
 * puts it in a dialog.
 */
@Component({
  selector: 'qt-document-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DiagramFileView, FilePreviewDocx, FilePreviewFallback, FilePreviewImage, FilePreviewPdf, FilePreviewText],
  host: { class: 'contents' },
  template: `
    @if (damaged()) {
      <div class="qt-alert-warning text-sm mb-4" role="note">
        Some characters in this file could not be read: it was set down in an encoding other than UTF-8, and a � stands in for each. The file itself is unharmed, and Download fetches it exactly as it was written.
      </div>
    }
    @switch (kind()) {
      @case ('image') {
        <qt-file-preview-image [file]="file()" [fileUrl]="url()" />
      }
      @case ('pdf') {
        @defer (on immediate) {
          <qt-file-preview-pdf [file]="file()" [fileUrl]="url()" />
        } @placeholder {
          <div class="animate-pulse qt-text-secondary p-6">Loading PDF viewer…</div>
        }
      }
      @case ('docx') {
        <qt-file-preview-docx [html]="rendered.data() ?? null" [loading]="rendered.isLoading()" [error]="documentError()" />
      }
      @case ('diagram') {
        <qt-diagram-file-view [path]="entry().relativePath" [content]="text.data()?.content ?? null" [loading]="text.isLoading()" [error]="textError()" />
      }
      @case ('markdown') {
        @defer (on immediate) {
          <qt-file-preview-text [file]="file()" [content]="text.data()?.content ?? null" [loading]="text.isLoading()" [error]="textError()" />
        } @placeholder {
          <div class="animate-pulse qt-text-secondary p-6">Opening the file…</div>
        }
      }
      @case ('text') {
        @defer (on immediate) {
          <qt-file-preview-text [file]="file()" [content]="text.data()?.content ?? null" [loading]="text.isLoading()" [error]="textError()" />
        } @placeholder {
          <div class="animate-pulse qt-text-secondary p-6">Opening the file…</div>
        }
      }
      @default {
        <qt-file-preview-fallback [file]="file()" [fileUrl]="url()" />
      }
    }
  `,
})
export class DocumentViewer {
  readonly entry = input.required<ViewableEntry>();

  protected readonly kind = computed(() => documentPreviewKind(this.entry()));
  protected readonly file = computed(() => fileInfoOf(this.entry()));
  protected readonly url = computed(() => buildMountFileRawUrl(this.entry().mountPointId, this.entry().relativePath));

  protected readonly text = injectQuery(() => {
    const { mountPointId, relativePath } = this.entry();
    return {
      queryKey: queryKeys.mountPoints.content(mountPointId, relativePath),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        // A text file stored as a blob reads as base64 by default; the viewer wants its text.
        apiFetch<{ content: string; notUtf8?: true }>(`${buildMountFileItemUrl(mountPointId, relativePath)}?encoding=utf-8`, { signal }),
      enabled: ['markdown', 'text', 'diagram'].includes(this.kind()),
    };
  });
  /** The text shown has replacement characters for what did not decode (L195). */
  protected readonly damaged = computed(() => this.text.data()?.notUtf8 === true);
  protected readonly rendered = injectQuery(() => {
    const { mountPointId, relativePath } = this.entry();
    return {
      queryKey: queryKeys.mountPoints.rendered(mountPointId, relativePath),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ html: string }>(`${buildMountFileItemUrl(mountPointId, relativePath)}?action=render-html`, { signal }).then((r) => r.html),
      enabled: this.kind() === 'docx',
    };
  });

  protected readonly documentError = computed(() => {
    const error = this.rendered.error();
    return error ? apiErrorMessage(error, 'The document would not open') : null;
  });
  protected readonly textError = computed(() => {
    const error = this.text.error();
    if (!error) return null;
    return this.kind() === 'diagram' ? apiErrorMessage(error, 'The diagram would not open') : apiErrorMessage(error, 'The file would not open');
  });
}

/**
 * The viewer in a dialog, with Download and Share. Mount it while a file is open: `@if (viewing(); as entry)
 * { <qt-document-viewer-modal [entry]="entry" (closed)="viewing.set(null)" /> }`.
 */
@Component({
  selector: 'qt-document-viewer-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentViewer, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="entry().fileName" maxWidth="4xl" (closed)="closed.emit()">
      <qt-document-viewer [entry]="entry()" />
      <ng-container qtModalFooter>
        <div class="flex items-center justify-between gap-2">
          <span class="qt-text-xs qt-text-secondary truncate" [attr.title]="entry().relativePath">{{ entry().relativePath }} · read-only</span>
          <div class="flex gap-2">
            <button type="button" class="qt-button-secondary qt-button-sm" (click)="downloads.download(entry())">Download</button>
            @if (share.canShareFile(entry().fileName, entry().originalMimeType)) {
              <button #shareButton type="button" class="qt-button-secondary qt-button-sm" (click)="shareFile(shareButton)">Share…</button>
            }
            <button type="button" class="qt-button-primary qt-button-sm" (click)="closed.emit()">Close</button>
          </div>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class DocumentViewerModal {
  readonly entry = input.required<ViewableEntry>();
  readonly closed = output<void>();

  protected readonly share = inject(ShareService);
  protected readonly downloads = inject(DocumentDownload);

  protected shareFile(button: Element): void {
    void this.share.shareFile(documentShareRequest(this.entry()), button);
  }
}
