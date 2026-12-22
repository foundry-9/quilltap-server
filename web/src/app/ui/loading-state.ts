import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * A centred spinner with an optional message beneath it. The port of
 * `LoadingState` (`components/ui/LoadingState.tsx`).
 *
 * The host element is the container (`qt-loading-state` centres it), so a
 * class the caller writes on it lands where React's `className` did.
 *
 * @example
 * <qt-loading-state message="Loading characters..." />
 */
@Component({
  selector: 'qt-loading-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-loading-state' },
  template: `
    <div class="flex flex-col items-center gap-3">
      <div class="qt-spinner qt-text-brand"></div>
      @if (message()) {
        <p class="text-sm qt-text-secondary">{{ message() }}</p>
      }
    </div>
  `,
})
export class LoadingState {
  /** Optional message text; an empty one leaves the spinner alone. */
  readonly message = input('Loading...');
}
