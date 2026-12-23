import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import { ActivateOnKey } from '../../ui/activate-on-key';
import { Icon } from '../../ui/icon';
import { ErrorBox } from './error-box';

/** Choose the backup file, from the browse dialog or a drop (#334): the port of `RestoreItemSelector`. */
@Component({
  selector: 'qt-restore-file-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey, ErrorBox, Icon],
  host: { class: 'contents' },
  template: `
    <div class="space-y-4">
      <div>
        <div class="qt-label mb-3">Select Backup File</div>
        <div
          class="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer hover:qt-border-input transition-colors"
          [class]="dragActive() ? 'qt-border-primary qt-bg-primary/10' : 'qt-border-default'"
          role="button"
          tabindex="0"
          qtActivateOnKey
          [attr.aria-label]="label()"
          (click)="file.click()"
          (dragenter)="drag($event)"
          (dragover)="drag($event)"
          (dragleave)="drag($event)"
          (drop)="drop($event)"
        >
          <qt-icon name="plus" class="w-12 h-12 mx-auto qt-text-secondary mb-2" />
          <p class="qt-text-small">Click to select or drag and drop a backup file</p>
          <p class="qt-text-xs mt-1">Supports .zip backup files</p>
          @if (selectedFile(); as chosen) {
            <p class="text-sm qt-text-success mt-2">Selected: {{ chosen.name }}</p>
          }
          <input
            #file
            type="file"
            aria-label="Select Backup File"
            accept=".zip,application/zip"
            class="hidden"
            (change)="chosen.emit(file.files?.[0] ?? null)"
          />
        </div>
      </div>

      @if (error(); as message) {
        <qt-data-error-box [message]="message" />
      }
    </div>
  `,
})
export class RestoreFileStep {
  readonly selectedFile = input.required<File | null>();
  readonly error = input.required<string | null>();
  readonly chosen = output<File | null>();

  protected readonly dragActive = signal(false);

  protected label(): string {
    const file = this.selectedFile();
    return file
      ? `Backup file chosen: ${file.name}. Press to choose another`
      : 'Choose a backup file: drop one here or press to browse';
  }

  protected drag(event: DragEvent): void {
    // Without this the browser opens or downloads the dropped file.
    event.preventDefault();
    event.stopPropagation();
    this.dragActive.set(event.type !== 'dragleave');
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.dragActive.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) this.chosen.emit(file);
  }
}
