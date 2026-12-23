import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { CheckedInput } from './controlled';

/**
 * The one checkbox-plus-copy row the toggles share: the heading beside the
 * box, the description (the projected content) underneath. The port of
 * `SettingsToggleRow` (`components/settings/chat-settings/components/`).
 */
@Component({
  selector: 'qt-settings-toggle-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CheckedInput],
  host: { class: 'block' },
  template: `
    <label class="qt-settings-toggle-row">
      <input
        type="checkbox"
        class="qt-checkbox mt-1"
        [qtChecked]="checked()"
        [disabled]="disabled()"
        (qtCheckedChange)="toggled.emit($event)"
      />
      <div class="flex-1">
        <div class="qt-settings-section-heading">{{ heading() }}</div>
        <div class="qt-text-small mt-1"><ng-content /></div>
      </div>
    </label>
  `,
})
export class SettingsToggleRow {
  readonly checked = input.required<boolean>();
  readonly disabled = input(false);
  readonly heading = input.required<string>();
  readonly toggled = output<boolean>();
}
