import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Modal, ModalTitle } from '../../ui/modal';

/**
 * Asks before the built-in characters are put back as they first came: the
 * port of the reset dialog in `AuroraView` (`app/aurora/AuroraView.tsx`).
 */
@Component({
  selector: 'qt-reset-builtins-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      role="alertdialog"
      maxWidth="md"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 overflow-y-auto"
      overlayClass="character-import-dialog"
      [headerless]="true"
      [busy]="resetting()"
      (closed)="closed.emit()"
    >
      <qt-modal-title titleClass="mb-3 qt-dialog-title qt-text">Reset Built-in Characters</qt-modal-title>
      <p class="mb-5 qt-text-small">
        This will delete existing Lorian and Riya records if present, then re-import their first-run versions.
      </p>
      <div class="flex gap-2 justify-end">
        <button type="button" class="qt-button-secondary" [disabled]="resetting()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="resetting()" (click)="confirmed.emit()">
          {{ resetting() ? 'Resetting...' : 'Reset Built-ins' }}
        </button>
      </div>
    </qt-modal>
  `,
})
export class ResetBuiltinsDialog {
  readonly resetting = input(false);
  readonly confirmed = output<void>();
  readonly closed = output<void>();
}
