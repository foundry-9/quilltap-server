import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { DocumentStore } from '@/lib/library/document-stores';

import { Modal, ModalTitle } from '../../ui/modal';

/**
 * Asks before a folder's store moves into the database, and says what becomes
 * of the files and the pictures: the port of `ConvertToDatabaseDialog`
 * (`app/scriptorium/components/ConvertToDatabaseDialog.tsx`). Mount it with
 * `@if` for the store being converted.
 */
@Component({
  selector: 'qt-convert-store-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal dialogClass="p-6" bodyClass="overflow-y-auto" [headerless]="true" (closed)="closed.emit()">
      <qt-modal-title titleClass="qt-dialog-title mb-4">Convert &ldquo;{{ store().name }}&rdquo; to Database-Backed Storage</qt-modal-title>

      <div class="space-y-3 mb-5">
        <!-- No space round the path, as in React: its own margin parts it from the words. -->
        <p class="qt-text-small">
          Every file currently indexed in this document store will be read from<code class="mx-1 rounded qt-bg-muted px-1.5 py-0.5 text-xs">{{ store().basePath }}</code>and stored inside the encrypted mount-index database.
        </p>

        <ul class="list-disc pl-5 qt-text-small space-y-1">
          <li>Text files (<code>.md</code>, <code>.txt</code>) are stored as documents you can edit in-app.</li>
          <li>Binary files (<code>.pdf</code>, <code>.docx</code>, images) are stored as blobs.</li>
          <li><strong>Existing chunks and embeddings are preserved</strong> — no re-embedding required.</li>
          <li><strong>Your files on disk are left exactly where they are.</strong> You may delete them afterwards if you wish.</li>
        </ul>

        <div class="qt-alert-info">
          <p class="text-xs">
            <strong>Image caveat:</strong> images are transcoded to WebP on storage. A later Deconvert
            will round-trip them as <code>.webp</code>, not their original format.
          </p>
        </div>
      </div>

      <div class="flex gap-2 justify-end">
        <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button-primary" (click)="confirmed.emit()">Convert</button>
      </div>
    </qt-modal>
  `,
})
export class ConvertStoreDialog {
  readonly store = input.required<DocumentStore>();
  readonly confirmed = output<void>();
  readonly closed = output<void>();
}
