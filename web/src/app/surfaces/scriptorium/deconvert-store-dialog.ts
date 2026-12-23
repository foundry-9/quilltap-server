import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { DocumentStore } from '@/lib/library/document-stores';

import { Modal, ModalTitle } from '../../ui/modal';
import { DirectoryPicker } from './directory-picker';

/**
 * Asks which folder a database-backed store is written out to: the port of
 * `DeconvertToFilesystemDialog`
 * (`app/scriptorium/components/DeconvertToFilesystemDialog.tsx`).
 *
 * Kept mounted and shown while it has a store, as React keeps it, so the
 * folder last typed is still there at the next opening.
 */
@Component({
  selector: 'qt-deconvert-store-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DirectoryPicker, Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    @if (store(); as current) {
      <!-- React does not guard this dialog's words: Escape closes it unasked. -->
      <qt-modal
        dialogClass="p-6"
        bodyClass="overflow-y-auto"
        [headerless]="true"
        [dirty]="false"
        [closeOnClickOutside]="false"
        (closed)="closed.emit()"
      >
        <qt-modal-title titleClass="qt-dialog-title mb-4">Deconvert &ldquo;{{ current.name }}&rdquo; to Filesystem Storage</qt-modal-title>

        <form (submit)="submit($event)">
          <div class="space-y-3 mb-5">
            <p class="qt-text-small">
              Every document and blob in this store will be written out to disk under the target
              directory. The store will then switch to filesystem-backed, watching that directory
              for live changes.
            </p>

            <ul class="list-disc pl-5 qt-text-small space-y-1">
              <li>The target directory must be <strong>empty</strong> or not yet exist (it will be created).</li>
              <li>Existing chunks and embeddings are preserved — no re-embedding required.</li>
              <li>Files leave the encrypted mount-index database and land on disk as plain bytes.</li>
            </ul>
          </div>

          <div class="mb-4">
            <span class="qt-label mb-2 block">Target directory</span>
            <qt-directory-picker [(value)]="targetPath" required placeholder="/absolute/path/to/export" />
            <p class="mt-1 text-xs qt-text-secondary">Absolute filesystem path. Must be empty or nonexistent.</p>
          </div>

          <div class="flex gap-2 justify-end">
            <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
            <button
              type="submit"
              class="qt-button-primary"
              [class]="canSubmit() ? '' : 'opacity-50 cursor-not-allowed'"
              [disabled]="!canSubmit()"
            >Deconvert</button>
          </div>
        </form>
      </qt-modal>
    }
  `,
})
export class DeconvertStoreDialog {
  /** The store being written out; null while the dialog is closed. */
  readonly store = input.required<DocumentStore | null>();
  /** The folder chosen. */
  readonly confirmed = output<string>();
  readonly closed = output<void>();

  protected readonly targetPath = signal('');
  protected readonly canSubmit = computed(() => this.targetPath().trim().startsWith('/'));

  protected submit(event: Event): void {
    event.preventDefault();
    if (this.canSubmit()) this.confirmed.emit(this.targetPath().trim());
  }
}
