import { ChangeDetectionStrategy, Component, output, viewChild } from '@angular/core';

import { Modal, ModalTitle } from '../../ui/modal';
import { SummonWizard } from '../character-new/summon/summon-wizard';

/**
 * The dialog the Summon From Lore wizard is drawn in: the port of that dialog
 * in `AuroraView` (`app/aurora/AuroraView.tsx`). Closing it asks before it
 * throws away what the wizard holds.
 */
@Component({
  selector: 'qt-summon-from-lore-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, SummonWizard],
  host: { class: 'contents' },
  template: `
    <qt-modal
      #modal
      maxWidth="4xl"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 overflow-y-auto"
      overlayClass="character-import-dialog"
      [headerless]="true"
      [closeOnClickOutside]="false"
      [dirty]="wizard()?.dirty() ?? false"
      [busy]="wizard()?.busy() ?? false"
      (closed)="closed.emit()"
    >
      <div class="flex items-center justify-between mb-4">
        <qt-modal-title titleClass="qt-dialog-title qt-text">Summon From Lore</qt-modal-title>
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-lg border qt-border-default qt-bg-card px-3 py-1.5 text-sm qt-text-primary qt-shadow-sm hover:qt-bg-muted"
          (click)="modal.requestClose()"
        >
          Close
        </button>
      </div>
      @defer (on immediate) {
        <qt-summon-wizard #wizard (summoned)="summoned.emit()" (closed)="closed.emit()" />
      } @placeholder {
        <p class="qt-text-muted p-8 text-center">Loading wizard...</p>
      }
    </qt-modal>
  `,
})
export class SummonFromLoreDialog {
  readonly closed = output<void>();
  /** An import has settled: the shelf must read itself again. */
  readonly summoned = output<void>();

  // By name, not by class, so the wizard stays in a chunk of its own.
  protected readonly wizard = viewChild<SummonWizard>('wizard');
}
