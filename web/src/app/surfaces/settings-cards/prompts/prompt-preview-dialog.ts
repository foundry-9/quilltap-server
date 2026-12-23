import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Modal, ModalFooter } from '../../../ui/modal';
import { PlainMarkdown } from '../shared/plain-markdown';
import { type PromptTemplate } from './prompt-template';

/**
 * A prompt template, drawn as Markdown to read. The port of `PreviewModal`
 * (`components/settings/prompts/PreviewModal.tsx`).
 */
@Component({
  selector: 'qt-prompt-preview-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, PlainMarkdown],
  host: { class: 'block' },
  template: `
    <qt-modal maxWidth="4xl" [title]="template().name" (closed)="closed.emit()">
      <div class="mb-4">
        @if (template().description) {
          <p class="qt-text-small">{{ template().description }}</p>
        }
        @if (template().category || template().modelHint) {
          <div class="flex gap-2 mt-2">
            @if (template().category; as category) {
              <span class="px-2 py-0.5 qt-text-xs qt-bg-muted rounded">{{ category }}</span>
            }
            @if (template().modelHint; as hint) {
              <span class="px-2 py-0.5 qt-text-xs qt-bg-muted rounded">{{ hint }}</span>
            }
          </div>
        }
        @if (template().isBuiltIn) {
          <span class="inline-block px-2 py-0.5 text-xs font-medium qt-bg-primary/10 qt-text-brand rounded mt-2">Sample</span>
        }
      </div>

      <qt-plain-markdown
        class="border qt-border-default rounded-lg p-4 qt-bg-muted/30 prose prose-sm qt-prose-auto max-w-none"
        [content]="template().content"
      />

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-3 flex-wrap">
          <button
            type="button"
            class="px-4 py-2 text-sm rounded-md border qt-border-default qt-hover-accent"
            (click)="copied.emit()"
          >
            {{ justCopied() ? 'Copied!' : 'Copy to Clipboard' }}
          </button>
          @if (template().isBuiltIn) {
            <button
              type="button"
              class="px-4 py-2 text-sm rounded-md border qt-border-default qt-hover-accent"
              (click)="copiedAsNew.emit()"
            >
              Copy as New
            </button>
          }
          <button type="button" class="qt-button qt-button-primary" (click)="closed.emit()">Close</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class PromptPreviewDialog {
  readonly template = input.required<PromptTemplate>();
  /** Its text was put on the clipboard a moment ago. */
  readonly justCopied = input(false);
  readonly copied = output<void>();
  /** Make a new prompt from this one. */
  readonly copiedAsNew = output<void>();
  readonly closed = output<void>();
}
