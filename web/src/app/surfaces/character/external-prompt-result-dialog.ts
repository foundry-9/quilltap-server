import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { triggerDownload } from '../../data/file-download';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import { PlainMarkdown } from '../settings-cards/shared/plain-markdown';

/**
 * Shows the prompt that was written, to copy or download. The port of
 * `ExternalPromptResultDialog`
 * (`app/aurora/[id]/components/ExternalPromptResultDialog.tsx`).
 */
@Component({
  selector: 'qt-external-prompt-result-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Modal, ModalTitle, PlainMarkdown],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [headerless]="true"
      maxWidth="3xl"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 flex-1 min-h-0 flex flex-col"
      (closed)="closed.emit()"
    >
      <div class="flex items-center justify-between mb-4 flex-shrink-0">
        <qt-modal-title titleClass="qt-heading-4">Generated Prompt{{ characterName() ? ' for ' + characterName() : '' }}</qt-modal-title>
        <div class="flex items-center gap-2">
          <button type="button" [class]="buttonClass" title="Copy to clipboard" (click)="clipboard.copy(prompt())">
            @if (clipboard.copied()) {
              <qt-icon name="check" class="w-4 h-4 qt-text-success" />
              Copied
            } @else {
              <qt-icon name="copy" class="w-4 h-4" />
              Copy
            }
          </button>
          <button type="button" [class]="buttonClass" title="Download as Markdown file" (click)="download()">
            <qt-icon name="download" class="w-4 h-4" />
            Download
          </button>
        </div>
      </div>

      <div class="overflow-y-auto flex-1 pr-2 -mr-2 rounded-lg border qt-border-default qt-bg-default p-4">
        <qt-plain-markdown class="prose prose-sm dark:prose-invert max-w-none" [content]="prompt()" [gfm]="true" />
      </div>

      <div class="mt-4 flex justify-end flex-shrink-0">
        <button type="button" class="qt-button qt-button-primary" (click)="closed.emit()">Close</button>
      </div>
    </qt-modal>
  `,
})
export class ExternalPromptResultDialog {
  readonly characterName = input<string>();
  readonly prompt = input.required<string>();
  readonly closed = output<void>();

  protected readonly clipboard = copyToClipboard();
  protected readonly buttonClass =
    'inline-flex items-center gap-1.5 rounded-lg border qt-border-default qt-bg-card px-3 py-1.5 qt-label qt-text qt-shadow-sm hover:qt-bg-muted';

  protected download(): void {
    const name = (this.characterName() || 'character').replace(/[^a-zA-Z0-9-_ ]/g, '').trim();
    void triggerDownload(new Blob([this.prompt()], { type: 'text/markdown;charset=utf-8' }), `${name}-external-prompt.md`);
  }
}
