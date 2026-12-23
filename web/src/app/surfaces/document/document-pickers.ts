import { Injectable, inject } from '@angular/core';

import type { DocumentPickerDoor, PickedDocument } from '../../workspace/doors';
import { ItemDialog } from '../item-browser/item-dialog';
import type { DocumentPickerRequest } from './document-picker-host';

/** The window-level dialog behind {@link DocumentPickers}, fetched the first time it is wanted. */
@Injectable({ providedIn: 'root' })
class DocumentPickerDialog extends ItemDialog<DocumentPickerRequest> {
  protected readonly load = () => import('./document-picker-host').then((m) => m.DocumentPickerHost);
}

/**
 * The rail's Open Document: the chat-less picker, over every store
 * (`StandaloneDocumentPicker`, `components/layout/left-sidebar/sidebar-footer.tsx`).
 * It is the shell's `DocumentPickerDoor`; `app.config.ts` provides it as that.
 */
@Injectable({ providedIn: 'root' })
export class DocumentPickers implements DocumentPickerDoor {
  private readonly dialog = inject(DocumentPickerDialog);

  open(onSelect: (picked: PickedDocument) => void): void {
    this.dialog.open({ onSelect });
  }
}
