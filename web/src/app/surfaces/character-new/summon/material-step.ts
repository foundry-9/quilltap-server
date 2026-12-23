import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { formatBytes } from '@/lib/utils/format-bytes';

import { ActivateOnKey } from '../../../ui/activate-on-key';
import { SummonStore } from './summon-store';

const READABLE_TYPES = ['text/plain', 'text/markdown', 'application/pdf'];
const READABLE_ENDINGS = ['.txt', '.md', '.pdf'];

/** Step 1, the source material: files and pasted text. The port of `SourceMaterialStep` in `AIImportWizard.tsx`. */
@Component({
  selector: 'qt-summon-material-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey],
  host: { class: 'block space-y-4' },
  template: `
    <div>
      <h3 class="qt-heading-3 mb-2">Upload Source Files</h3>
      <p class="qt-text-small qt-text-muted mb-3">
        Upload wiki pages, character sheets, story documents, or any text files describing a character. Supports .txt, .md, and .pdf files.
      </p>

      <div
        class="qt-border-default border-2 border-dashed rounded-lg p-6 text-center cursor-pointer hover:qt-border-accent transition-colors"
        role="button"
        tabindex="0"
        qtActivateOnKey
        aria-label="Choose source files: drop them here or press to browse"
        (click)="chooser.click()"
        (dragover)="$event.preventDefault()"
        (drop)="drop($event)"
      >
        <input #chooser type="file" class="hidden" aria-label="Source files" accept=".txt,.md,.pdf" multiple (change)="choose(chooser)" (click)="$event.stopPropagation()" />
        <p class="qt-text-muted">{{ summon.uploading() ? 'Uploading...' : 'Drop files here or click to browse' }}</p>
      </div>

      @if (summon.uploadError(); as message) {
        <p class="qt-text-small qt-text-destructive mt-2">{{ message }}</p>
      }

      @if (summon.files().length > 0) {
        <div class="mt-3 space-y-2">
          @for (file of summon.files(); track file.id) {
            <div class="flex items-center justify-between qt-bg-muted rounded px-3 py-2">
              <span class="qt-text-small truncate mr-2">{{ file.name }} ({{ size(file.size) }})</span>
              <button
                type="button"
                class="qt-button-ghost qt-button-sm qt-text-destructive hover:qt-text-destructive flex-shrink-0"
                (click)="summon.removeFile(file.id)"
              >
                Remove
              </button>
            </div>
          }
        </div>
      }
    </div>

    <div>
      <h3 class="qt-heading-3 mb-2">Freeform Text</h3>
      <p class="qt-text-small qt-text-muted mb-3">Paste any additional character information, backstory, or notes here.</p>
      <textarea
        #text
        aria-label="Freeform text"
        class="qt-input w-full"
        rows="8"
        placeholder="Paste character descriptions, wiki content, backstory, personality notes..."
        [value]="summon.text()"
        (input)="summon.text.set(text.value)"
      ></textarea>
    </div>
  `,
})
export class SummonMaterialStep {
  protected readonly summon = inject(SummonStore);
  protected readonly size = formatBytes;

  protected choose(chooser: HTMLInputElement): void {
    const files = [...(chooser.files ?? [])];
    chooser.value = '';
    if (files.length > 0) void this.summon.upload(files);
  }

  protected drop(event: DragEvent): void {
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])].filter(
      (file) => READABLE_TYPES.includes(file.type) || READABLE_ENDINGS.some((ending) => file.name.endsWith(ending)),
    );
    if (files.length > 0) void this.summon.upload(files);
  }
}
