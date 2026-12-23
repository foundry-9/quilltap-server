import { ChangeDetectionStrategy, Component, output } from '@angular/core';

import { Modal, ModalTitle } from '../../ui/modal';
import { notPortedSentence } from '../../workspace/doors';

/**
 * The dialog the Summon From Lore wizard is drawn in: the port of that dialog
 * in `AuroraView` (`app/aurora/AuroraView.tsx`). The wizard itself
 * (`components/settings/ai-import/AIImportWizard.tsx`) is lane L12's; until it
 * lands the dialog says so.
 */
@Component({
  selector: 'qt-summon-from-lore-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <qt-modal
      maxWidth="4xl"
      dialogClass="rounded-2xl border qt-border-default qt-bg-card shadow-2xl"
      bodyClass="p-6 overflow-y-auto"
      overlayClass="character-import-dialog"
      [headerless]="true"
      [closeOnClickOutside]="false"
      (closed)="closed.emit()"
    >
      <div class="flex items-center justify-between mb-4">
        <qt-modal-title titleClass="qt-dialog-title qt-text">Summon From Lore</qt-modal-title>
        <button
          type="button"
          class="inline-flex items-center justify-center rounded-lg border qt-border-default qt-bg-card px-3 py-1.5 text-sm qt-text-primary qt-shadow-sm hover:qt-bg-muted"
          (click)="closed.emit()"
        >
          Close
        </button>
      </div>
      <p class="qt-text-secondary">{{ notice }}</p>
    </qt-modal>
  `,
})
export class SummonFromLoreDialog {
  readonly closed = output<void>();
  protected readonly notice = notPortedSentence('The Summon From Lore wizard');
}
