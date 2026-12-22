import { ChangeDetectionStrategy, Component, booleanAttribute, input, output } from '@angular/core';

/**
 * An error alert with an optional retry button. The port of `ErrorAlert`
 * (`components/ui/ErrorAlert.tsx`).
 *
 * React draws the Retry button when it is given a retry handler; here the
 * caller says so with `retryable`, and the click is the `retried` output.
 *
 * @example
 * <qt-error-alert [message]="error()" rootClass="mb-4" retryable (retried)="reload()" />
 */
@Component({
  selector: 'qt-error-alert',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-alert-error" [class]="rootClass()">
      <div class="flex items-center justify-between gap-4">
        <div class="flex-1">
          <p class="qt-label">{{ message() }}</p>
        </div>
        @if (retryable()) {
          <button type="button" class="qt-button-ghost qt-button-sm flex-shrink-0" (click)="retried.emit()">Retry</button>
        }
      </div>
    </div>
  `,
})
export class ErrorAlert {
  /** Error message to display. */
  readonly message = input.required<string>();
  /** Whether to offer the Retry button. */
  readonly retryable = input(false, { transform: booleanAttribute });
  /** Optional classes for the alert container. */
  readonly rootClass = input('');
  /** The Retry button was clicked. */
  readonly retried = output<void>();
}
