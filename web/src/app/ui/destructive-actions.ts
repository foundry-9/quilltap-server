import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';

/**
 * The footer of every destructive confirmation: Cancel, focused when the
 * dialog opens, and a red button that names what it does ("Delete chat",
 * "Discard changes"). The port of `DestructiveActions`
 * (`components/ui/DestructiveActions.tsx`). The alert dialog draws it for a
 * confirmation with `tone: 'danger'`, and the bespoke delete dialogs draw it
 * in their own `qt-modal` footers, so every "this click deletes" looks and
 * behaves alike.
 *
 * The verb is plain; the dialog's body text carries the house voice.
 */
@Component({
  selector: 'qt-destructive-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="flex gap-3 justify-end">
      <!-- Cancel takes focus on open, so Enter never deletes by accident.
           data-autofocus lets the dialog's focus directive put it there when
           the footer was drawn before the dialog was in the document. -->
      <button
        #cancel
        type="button"
        class="qt-button-secondary"
        [disabled]="busy()"
        [attr.data-autofocus]="focusCancel() ? '' : null"
        (click)="cancelled.emit()"
      >
        {{ cancelLabel() }}
      </button>
      <button
        type="button"
        class="qt-button-destructive"
        [disabled]="busy() || confirmDisabled()"
        [attr.aria-busy]="busy() ? 'true' : null"
        (click)="confirmed.emit()"
      >
        {{ busy() && busyLabel() ? busyLabel() : confirmLabel() }}
      </button>
    </div>
  `,
})
export class DestructiveActions {
  /** The plain verb (+ noun) on the red button. Never "Confirm" or "OK". */
  readonly confirmLabel = input.required<string>();
  /** Defaults to "Cancel". */
  readonly cancelLabel = input('Cancel');
  /** The action is under way: both buttons are disabled and the verb says so. */
  readonly busy = input(false);
  /** Shown on the red button while `busy`; the verb itself when absent. */
  readonly busyLabel = input<string>();
  /** Hold the red button back (a typed-word step not yet satisfied). */
  readonly confirmDisabled = input(false);
  /**
   * Cancel takes focus when the footer is first drawn (and when its dialog
   * opens, if that is later). A typed-word step turns this
   * off so its own field keeps focus; the red button stays disabled until the
   * word is typed, so Enter still cannot delete by accident.
   */
  readonly focusCancel = input(true);

  readonly confirmed = output<void>();
  readonly cancelled = output<void>();

  private readonly cancel = viewChild<ElementRef<HTMLButtonElement>>('cancel');

  constructor() {
    // React's autoFocus: once, when the footer is first drawn. A footer that
    // arrives in a dialog already open (a second step) takes focus here; one
    // drawn before its dialog is in the document is found by data-autofocus.
    afterNextRender(() => {
      if (this.focusCancel()) this.cancel()?.nativeElement.focus();
    });
  }
}
