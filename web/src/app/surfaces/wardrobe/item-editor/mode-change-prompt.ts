import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { Modal, ModalFooter } from '../../../ui/modal';

/**
 * Asked when an outfit with components is switched back to a single garment:
 * the components go, and the types they were giving it are kept or reset. The
 * port of `WardrobeModeChangePrompt`
 * (`components/wardrobe/wardrobe-item-editor/WardrobeModeChangePrompt.tsx`).
 */
@Component({
  selector: 'qt-wardrobe-mode-change-prompt',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      role="alertdialog"
      title="Switch to a single garment?"
      maxWidth="md"
      footerClass="qt-dialog-footer-default flex flex-wrap gap-2 justify-end"
      (closed)="cancelled.emit()"
    >
      <p class="qt-text-small">
        This will discard the {{ componentCount() }} component{{ componentCount() === 1 ? '' : 's' }}. Keep types as they are now, or reset?
      </p>
      <ng-container qtModalFooter>
        <button type="button" (click)="cancelled.emit()" class="qt-button-ghost">Cancel</button>
        <button type="button" (click)="resetChosen.emit()" class="qt-button-secondary">Reset types</button>
        <button type="button" (click)="keepChosen.emit()" class="qt-button-primary">Keep types</button>
      </ng-container>
    </qt-modal>
  `,
})
export class WardrobeModeChangePrompt {
  /** How many components will be discarded. */
  readonly componentCount = input.required<number>();

  readonly cancelled = output<void>();
  readonly resetChosen = output<void>();
  readonly keepChosen = output<void>();
}
