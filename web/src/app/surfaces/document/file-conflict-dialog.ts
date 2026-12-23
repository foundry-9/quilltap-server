import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { formatDateTime } from '@/lib/format-time';
import { getConflictDescription, type ConflictResolution, type FileConflictInfo } from '@/lib/ui/file-conflict';
import { formatBytes } from '@/lib/utils/format-bytes';

import { Modal, ModalFooter } from '../../ui/modal';

export type { ConflictResolution, FileConflictInfo } from '@/lib/ui/file-conflict';

/**
 * A file attached to a project's chat that the project already has: replace
 * it, keep both, or skip the upload. The port of `FileConflictDialog`
 * (`components/chat/FileConflictDialog.tsx`); the Salon's composer opens it.
 *
 * @example
 * @if (conflict(); as clash) {
 *   <qt-file-conflict-dialog [conflict]="clash" [resolving]="resolving()" (resolved)="resolve($event)" (closed)="cancel()" />
 * }
 */
@Component({
  selector: 'qt-file-conflict-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal title="File Already Exists" [closeOnClickOutside]="!resolving()" [closeOnEscape]="!resolving()" (closed)="closed.emit()">
      <div class="space-y-4">
        <p class="qt-text-secondary">{{ description() }}</p>

        <div class="p-3 qt-bg-muted rounded-lg">
          <div class="flex items-center gap-2 mb-2">
            <span class="text-lg">📄</span>
            <span class="font-medium">Existing File</span>
          </div>
          <div class="text-sm space-y-1 ml-7">
            <div class="font-medium">{{ conflict().existingFile.filename }}</div>
            <div class="qt-text-xs qt-text-secondary">{{ existingFacts() }}</div>
          </div>
        </div>

        <div class="p-3 qt-bg-muted rounded-lg">
          <div class="flex items-center gap-2 mb-2">
            <span class="text-lg">📎</span>
            <span class="font-medium">New File</span>
          </div>
          <div class="text-sm space-y-1 ml-7">
            <div class="font-medium">{{ conflict().newFile.filename }}</div>
            <div class="qt-text-xs qt-text-secondary">{{ bytes(conflict().newFile.size) }}</div>
          </div>
        </div>

        <div class="qt-text-xs qt-text-secondary space-y-1 border-t pt-3">
          <p><strong>Replace:</strong> Delete the existing file and upload the new one.</p>
          <p><strong>Keep Both:</strong> Upload the new file with a modified name (e.g., &quot;file (1).pdf&quot;).</p>
          <p><strong>Skip Upload:</strong> Cancel and keep the existing file.</p>
        </div>
      </div>
      <ng-container qtModalFooter>
        <div class="flex flex-col sm:flex-row justify-end gap-2">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="resolving()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button qt-button-secondary" [disabled]="resolving()" (click)="resolve('skip')">{{ busy('skip') ? 'Skipping...' : 'Skip Upload' }}</button>
          <button type="button" class="qt-button qt-button-secondary" [disabled]="resolving()" (click)="resolve('keepBoth')">{{ busy('keepBoth') ? 'Uploading...' : 'Keep Both' }}</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="resolving()" (click)="resolve('replace')">{{ busy('replace') ? 'Replacing...' : 'Replace' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class FileConflictDialog {
  readonly conflict = input.required<FileConflictInfo>();
  /** The chosen resolution is being carried out. */
  readonly resolving = input(false);

  readonly resolved = output<ConflictResolution>();
  readonly closed = output<void>();

  protected readonly bytes = formatBytes;
  private readonly chosen = signal<ConflictResolution | null>(null);
  protected readonly description = computed(() => getConflictDescription(this.conflict().conflictType));
  protected readonly existingFacts = computed(() => {
    const { size, createdAt } = this.conflict().existingFile;
    return `${formatBytes(size)} • Uploaded ${formatDateTime(createdAt)}`;
  });

  protected busy(resolution: ConflictResolution): boolean {
    return this.resolving() && this.chosen() === resolution;
  }

  protected resolve(resolution: ConflictResolution): void {
    this.chosen.set(resolution);
    this.resolved.emit(resolution);
  }
}
