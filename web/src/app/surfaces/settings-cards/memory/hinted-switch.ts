import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { CONTROLLED } from '../shared/controlled';

/**
 * A maintenance phase's checkbox, its name and a hint under it. The port of
 * `Switch` (`components/tools/memory-maintenance-card.tsx`).
 */
@Component({
  selector: 'qt-hinted-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block' },
  template: `
    <label class="flex items-start gap-3 qt-body">
      <input
        type="checkbox"
        class="qt-checkbox mt-1"
        [qtChecked]="checked()"
        [disabled]="disabled()"
        (qtCheckedChange)="toggled.emit($event)"
      />
      <span>
        <span>{{ label() }}</span>
        <span class="block qt-text-xs qt-text-muted">{{ hint() }}</span>
      </span>
    </label>
  `,
})
export class HintedSwitch {
  readonly checked = input.required<boolean>();
  readonly disabled = input(false);
  readonly label = input.required<string>();
  readonly hint = input.required<string>();
  readonly toggled = output<boolean>();
}
