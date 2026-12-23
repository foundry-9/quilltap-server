import { ChangeDetectionStrategy, Component } from '@angular/core';

import type { PickedDocument } from '../../workspace/doors';
import { injectItemDialog } from '../item-browser/item-dialog';
import { DocumentPickerModal } from './document-picker-modal';

/** What is done with the choice. */
export interface DocumentPickerRequest {
  onSelect: (picked: PickedDocument) => void;
}

/** Draws the chat-less picker while `DocumentPickers` has it open. */
@Component({
  selector: 'qt-document-picker-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPickerModal],
  template: `
    @if (dialog.isOpen()) {
      <qt-document-picker-modal [chatId]="null" (picked)="dialog.context()?.onSelect($event)" (closed)="dialog.close()" />
    }
  `,
})
export class DocumentPickerHost {
  protected readonly dialog = injectItemDialog<DocumentPickerRequest>();
}
