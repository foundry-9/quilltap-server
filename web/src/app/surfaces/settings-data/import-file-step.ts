import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { formatBytes } from '@/lib/utils/format-bytes';

import { ActivateOnKey } from '../../ui/activate-on-key';
import { ErrorBox } from './error-box';

/** Choose the `.qtap` file, from the browse dialog or a drop. */
@Component({
  selector: 'qt-import-file-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, ErrorBox],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <p class="qt-text-small qt-text-secondary">Select a Quilltap export file (.qtap) to import.</p>

      <div
        class="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors"
        [class]="dragActive() ? 'qt-border-primary qt-bg-primary/10' : 'qt-border-default hover:qt-border-primary/50'"
        role="button"
        tabindex="0"
        qtActivateOnKey
        aria-label="Choose a Quilltap export file: drop one here or press to browse"
        (click)="file.click()"
        (dragenter)="drag($event)"
        (dragover)="drag($event)"
        (dragleave)="drag($event)"
        (drop)="drop($event)"
      >
        <input
          #file
          type="file"
          aria-label="Quilltap export file"
          accept=".qtap,.json"
          class="hidden"
          (change)="choose(file.files)"
        />
        <svg class="w-12 h-12 mx-auto mb-3 qt-text-secondary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            stroke-width="1.5"
            d="M12 16v-4m0-4v4m0 0l3.09-3.09m-6.18 0L12 12m0 0l-3.09-3.09m6.18 0L12 12"
          />
        </svg>
        <p class="qt-text font-medium">Drag and drop a .qtap file here</p>
        <p class="qt-text-secondary text-sm mt-1">or click to browse</p>
      </div>

      @if (selectedFile(); as chosen) {
        <div class="p-4 qt-bg-muted/50 rounded-lg">
          <p class="font-medium qt-text truncate">{{ chosen.name }}</p>
          <p class="qt-text-small qt-text-secondary mt-1">{{ size(chosen.size) }}</p>
        </div>
      }

      @if (error(); as message) {
        <qt-data-error-box [message]="message" />
      }
    </div>
  `,
})
export class ImportFileStep {
  readonly selectedFile = input.required<File | null>();
  /** Why the last file offered was not taken. */
  readonly error = input.required<string | null>();
  readonly chosen = output<File>();

  protected readonly dragActive = signal(false);
  protected readonly size = formatBytes;

  protected choose(files: FileList | null | undefined): void {
    const file = files?.[0];
    if (file) this.chosen.emit(file);
  }

  protected drag(event: DragEvent): void {
    // Without this the browser opens or downloads the dropped file.
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== 'dragover') this.dragActive.set(event.type === 'dragenter');
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.dragActive.set(false);
    this.choose(event.dataTransfer?.files);
  }
}
