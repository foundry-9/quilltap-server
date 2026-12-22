import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output } from '@angular/core';

/**
 * A standard form actions footer with cancel and submit buttons. The port of
 * `FormActions` (`components/ui/FormActions.tsx`).
 *
 * React draws the submit button when it is given a submit handler or when
 * `type` is `submit`. An Angular component cannot tell whether anyone listens
 * to an output, so the caller says it with `submittable`; it is on unless
 * turned off, because a footer with only Cancel is the rare case.
 *
 * @example
 * <qt-form-actions submitLabel="Create" [loading]="saving()" (cancelled)="close()" (submitted)="save()" />
 */
@Component({
  selector: 'qt-form-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex gap-2 justify-end' },
  template: `
    <button type="button" class="qt-button-secondary" [disabled]="loading()" (click)="cancelled.emit()">{{ cancelLabel() }}</button>
    @if (showSubmit()) {
      <button [type]="type()" class="qt-button-primary" [disabled]="disabled() || loading()" (click)="submitted.emit()">
        @if (loading()) {
          <span class="flex items-center gap-2"><span class="qt-spinner-sm"></span>{{ submitLabel() }}</span>
        } @else {
          <ng-container>{{ submitLabel() }}</ng-container>
        }
      </button>
    }
  `,
})
export class FormActions {
  /** Label for the submit button. */
  readonly submitLabel = input('Save');
  /** Label for the cancel button. */
  readonly cancelLabel = input('Cancel');
  /** Whether a submit is in progress: both buttons are disabled and the submit button shows a spinner. */
  readonly loading = input(false, { transform: booleanAttribute });
  /** Whether the submit button is disabled. Cancel stays usable: an invalid form can still be abandoned. */
  readonly disabled = input(false, { transform: booleanAttribute });
  /** The submit button's type, which decides whether it submits the form around it. */
  readonly type = input<'button' | 'submit'>('button');
  /** Whether there is a submit action at all. A `submit` type always has one. */
  readonly submittable = input(true, { transform: booleanAttribute });

  /** The cancel button was clicked. */
  readonly cancelled = output<void>();
  /** The submit button was clicked. */
  readonly submitted = output<void>();

  protected readonly showSubmit = computed(() => this.submittable() || this.type() === 'submit');
}
