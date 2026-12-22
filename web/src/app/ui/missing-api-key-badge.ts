import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * A warning badge for something that requires an API key but has none
 * configured. The port of `MissingApiKeyBadge`
 * (`components/ui/MissingApiKeyBadge.tsx`).
 *
 * Uses `qt-badge-warning` for the usual amber warning look. The host element
 * is the badge itself, so a class the caller writes on it (`class="ml-2"`)
 * sits beside the badge's own.
 *
 * @example
 * <qt-missing-api-key-badge />
 * <qt-missing-api-key-badge class="ml-2" message="Key Missing" />
 */
@Component({
  selector: 'qt-missing-api-key-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-badge-warning' },
  template: '⚠️ {{ message() }}',
})
export class MissingApiKeyBadge {
  /** Optional custom message. */
  readonly message = input('No API Key');
}
