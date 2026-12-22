import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';

import { Modal, ModalTitle } from './modal';

/**
 * The dialog behind the dialog service's `prompt`: a message, one text field
 * (focused and selected when it opens), Cancel and OK. The port of
 * `PromptDialog` (`components/prompt-dialog.tsx`).
 *
 * Mounted only by the dialog service; a surface asks through that.
 */
@Component({
  selector: 'qt-prompt-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'contents' },
  template: `
    <!-- Raised to the lightbox layer, as the alert dialog is. The field holds
         nothing the shell should guard: Escape and the backdrop are its Cancel. -->
    <qt-modal
      [headerless]="true"
      [dirty]="false"
      dialogClass="p-6 min-w-[20rem]"
      bodyClass="overflow-y-auto"
      overlayClass="z-[100]"
      (closed)="closed.emit(undefined)"
    >
      <form (submit)="submit($event)">
        <div class="qt-dialog-body qt-dialog-body-default !px-0 !py-0 mb-4">
          <qt-modal-title titleClass="text-sm font-normal qt-text whitespace-pre-wrap break-words">{{ message() }}</qt-modal-title>
        </div>
        <input
          #field
          type="text"
          class="qt-input w-full mb-6"
          [value]="value()"
          [attr.aria-label]="message()"
          (input)="value.set(field.value)"
        />
        <div class="flex gap-3 justify-end">
          <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit(undefined)">
            {{ cancelLabel() }}
          </button>
          <button type="submit" class="qt-button qt-button-primary">{{ confirmLabel() }}</button>
        </div>
      </form>
    </qt-modal>
  `,
})
export class PromptDialog {
  readonly message = input.required<string>();
  readonly defaultValue = input('');
  readonly confirmLabel = input('OK');
  readonly cancelLabel = input('Cancel');

  /** The entered text; nothing when cancelled (Escape, the backdrop, Cancel). */
  readonly closed = output<string | undefined>();

  protected readonly value = linkedSignal(() => this.defaultValue());
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');

  constructor() {
    afterNextRender(() => {
      const element = this.field()?.nativeElement;
      if (!element) return;
      element.focus();
      element.select();
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.closed.emit(this.value());
  }
}
