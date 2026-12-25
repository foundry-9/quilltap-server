import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Modal, ModalTitle } from '../../ui/modal';

let nextImportDialogId = 0;

/**
 * Picks a SillyTavern card to import. The shelf sends the form.
 */
@Component({
  selector: 'qt-character-import-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <!-- A chosen file is nothing to lose, so closing asks nothing. -->
    <qt-modal
      maxWidth="md"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 overflow-y-auto"
      overlayClass="character-import-dialog"
      [headerless]="true"
      [busy]="importing()"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="mb-4 qt-dialog-title qt-text">Import from SillyTavern</qt-modal-title>
      <form #form (submit)="submit($event, form)">
        <div class="mb-4">
          <label [attr.for]="fileId" class="mb-2 qt-label">Select a SillyTavern character card (PNG, CharX or JSON)</label>
          <input
            [id]="fileId"
            type="file"
            name="file"
            accept=".png,.json,.charx"
            required
            class="block w-full qt-text-small file:mr-4 file:rounded-md file:border-0 file:qt-bg-primary/20 file:px-4 file:py-2 file:font-semibold file:qt-text-brand hover:file:qt-bg-primary/30"
          />
        </div>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button-secondary" [disabled]="importing()" (click)="closed.emit()">Cancel</button>
          <button type="submit" class="qt-button qt-button-primary" [disabled]="importing()">
            {{ importing() ? 'Importing...' : 'Import' }}
          </button>
        </div>
      </form>
    </qt-modal>
  `,
})
export class CharacterImportDialog {
  /** The card is on its way: the buttons wait. */
  readonly importing = input(false);
  /** The form as chosen, its file under `file`. */
  readonly submitted = output<FormData>();
  readonly closed = output<void>();

  protected readonly fileId = `qt-character-import-${++nextImportDialogId}`;

  protected submit(event: Event, form: HTMLFormElement): void {
    event.preventDefault();
    if (this.importing()) return;
    this.submitted.emit(new FormData(form));
  }
}
