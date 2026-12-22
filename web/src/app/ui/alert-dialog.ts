import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ConfirmTone } from '@/lib/ui/confirm';
import { copyText } from '@/lib/ui/copy-text';

import { DestructiveActions } from './destructive-actions';
import { Modal, ModalTitle } from './modal';

/**
 * The dialog behind the dialog service's `alert` and `confirm`: the message,
 * and either the given buttons (the last one primary), a single Close, or a
 * named confirmation (Cancel and its verb; red, with Cancel focused, when the
 * tone is `danger`). The port of `AlertDialog` (`components/alert-dialog.tsx`).
 *
 * Mounted only by the dialog service; a surface asks through that.
 */
@Component({
  selector: 'qt-alert-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, DestructiveActions],
  host: { class: 'contents' },
  template: `
    <!-- Raised to the lightbox layer: the dialog service summons it, and a
         confirm asked from inside a lightbox (z-[100]) must paint above it.
         Among other dialogs it is on top by its place in the document. -->
    <qt-modal
      role="alertdialog"
      [headerless]="true"
      dialogClass="p-6"
      bodyClass="overflow-y-auto"
      overlayClass="z-[100]"
      (closed)="closed.emit(undefined)"
    >
      <div class="qt-dialog-body qt-dialog-body-default !px-0 !py-0 mb-6">
        <qt-modal-title titleClass="text-sm font-normal qt-text whitespace-pre-wrap break-words">{{ message() }}</qt-modal-title>
      </div>
      @if (danger()) {
        <qt-destructive-actions
          [confirmLabel]="confirmLabel() ?? ''"
          [cancelLabel]="cancelLabel()"
          (confirmed)="closed.emit(confirmLabel())"
          (cancelled)="closed.emit(cancelLabel())"
        />
      } @else {
        <div class="flex gap-3 justify-end">
          @if (showCopy()) {
            <button type="button" class="qt-copy-button" (click)="copy()">📋 Copy</button>
          }
          @for (label of dialogButtons(); track label; let last = $last) {
            <button
              type="button"
              class="qt-button"
              [class.qt-button-primary]="last"
              [class.qt-button-secondary]="!last"
              (click)="closed.emit(label)"
            >
              {{ label }}
            </button>
          }
        </div>
      }
    </qt-modal>
  `,
})
export class AlertDialog {
  readonly message = input.required<string>();
  /** Plain buttons, last one primary. Ignored when `confirmLabel` is given. */
  readonly buttons = input<readonly string[]>();
  readonly showCopy = input(true);
  /** A confirmation that names its own buttons: Cancel (`cancelLabel`) and this verb. */
  readonly confirmLabel = input<string>();
  /** Defaults to "Cancel". Only with `confirmLabel`. */
  readonly cancelLabel = input('Cancel');
  /** `danger` draws the verb red with Cancel focused. Only with `confirmLabel`. */
  readonly tone = input<ConfirmTone>('default');

  /** The pressed button's label; nothing on Escape or the backdrop. */
  readonly closed = output<string | undefined>();

  // A named confirmation draws Cancel and its verb; otherwise the given
  // buttons, or a single Close.
  protected readonly dialogButtons = computed<readonly string[]>(() => {
    const confirmLabel = this.confirmLabel();
    if (confirmLabel) return [this.cancelLabel(), confirmLabel];
    const buttons = this.buttons();
    return buttons && buttons.length > 0 ? buttons : ['Close'];
  });

  protected readonly danger = computed(() => this.confirmLabel() !== undefined && this.tone() === 'danger');

  protected copy(): void {
    void copyText(this.message());
  }
}
