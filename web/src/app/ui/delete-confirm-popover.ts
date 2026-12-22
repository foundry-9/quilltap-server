import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';

/**
 * A confirmation popover for a delete, hung from the caller's relatively
 * positioned parent: the inline form of a destructive confirmation (the dialog
 * form is the dialog service's `confirm` with `tone: 'danger'`, or
 * `qt-destructive-actions`). The port of `DeleteConfirmPopover`
 * (`components/ui/DeleteConfirmPopover.tsx`). A quiet toggle opens it, and its
 * red button names what goes ("Delete profile").
 *
 * A small alert dialog: Cancel takes focus on open, Escape closes it, and
 * focus returns to whatever held it before (the toggle).
 */
@Component({
  selector: 'qt-delete-confirm-popover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (open()) {
      <div [class]="align() === 'end' ? 'absolute right-0 top-full z-50' : 'absolute top-0 left-0 z-50'">
        <div
          class="qt-popover mt-2 min-w-48"
          role="alertdialog"
          [attr.id]="popoverId() ?? null"
          [attr.aria-label]="message()"
        >
          <p class="text-sm qt-text mb-4">{{ message() }}</p>
          <div class="flex gap-2 justify-end">
            <button
              #cancel
              type="button"
              class="qt-button-secondary qt-button-sm"
              [disabled]="deleting()"
              (click)="cancelled.emit()"
            >
              Cancel
            </button>
            <button
              type="button"
              class="qt-button-destructive qt-button-sm"
              [disabled]="deleting()"
              (click)="confirmed.emit()"
            >
              @if (deleting()) {
                <span class="flex items-center gap-2">
                  <span class="qt-spinner-sm"></span>
                  Deleting...
                </span>
              } @else {
                {{ confirmLabel() }}
              }
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class DeleteConfirmPopover {
  /** Whether the popover is open. */
  readonly open = input.required<boolean>();
  /** The question; "Delete this item?" by default. */
  readonly message = input('Delete this item?');
  /** The plain verb (+ noun) on the red button: "Delete profile". Never "Confirm" or "OK". */
  readonly confirmLabel = input.required<string>();
  /** Whether the delete is under way. */
  readonly deleting = input(false);
  /** Id for the popover, so the toggle can point at it with `aria-controls`. */
  readonly popoverId = input<string>();
  /**
   * Which edge of the relative parent it hangs from: `start` (the default)
   * over its left edge, `end` below it on the right, for a toggle at the end
   * of a row.
   */
  readonly align = input<'start' | 'end'>('start');

  readonly cancelled = output<void>();
  readonly confirmed = output<void>();

  private readonly cancelButton = viewChild<ElementRef<HTMLButtonElement>>('cancel');

  constructor() {
    // The opener is read as the open edge is seen, before Cancel takes focus.
    let opener: HTMLElement | null = null;
    effect((onCleanup) => {
      if (!this.open()) return;
      opener = untracked(() => document.activeElement as HTMLElement | null);
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        this.cancelled.emit();
      };
      document.addEventListener('keydown', onKeyDown);
      onCleanup(() => {
        document.removeEventListener('keydown', onKeyDown);
        const previous = opener;
        opener = null;
        if (previous && previous.isConnected) previous.focus();
      });
    });
    effect(() => {
      this.cancelButton()?.nativeElement.focus();
    });
  }
}
