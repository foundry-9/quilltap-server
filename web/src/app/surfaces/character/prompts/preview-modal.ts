import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { CharacterSystemPrompt } from '@/lib/ui/character/system-prompts';

import { Modal, ModalFooter } from '../../../ui/modal';
import { PlainMarkdown } from '../../settings-cards/shared/plain-markdown';

/**
 * A system prompt, drawn for reading, with a way to edit it. The port of
 * `PreviewModal`
 * (`components/characters/system-prompts-editor/PreviewModal.tsx`).
 */
@Component({
  selector: 'qt-prompt-preview-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, PlainMarkdown],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="prompt().name" maxWidth="2xl" [showCloseButton]="true" (closed)="closed.emit()">
      <qt-plain-markdown
        class="border qt-border-default rounded-lg p-4 qt-bg-muted/30 prose prose-sm qt-prose-auto max-w-none max-h-[60cqh] overflow-y-auto"
        [content]="prompt().content"
      />

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-3">
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Close</button>
          <button type="button" class="qt-button-primary" (click)="editAsked.emit(prompt())">Edit</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class PreviewModal {
  readonly prompt = input.required<CharacterSystemPrompt>();
  readonly closed = output<void>();
  readonly editAsked = output<CharacterSystemPrompt>();
}
