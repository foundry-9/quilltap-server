import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { CheckedInput } from './controlled';

const BOX = 'flex items-start gap-3 p-4 border qt-border-default rounded';

/**
 * A setting's checkbox in a bordered row, its name and what it does beside
 * it: the row several cards draw for themselves in React (`AutomationSettings`,
 * `TokenDisplaySettings`, `ThinkingDisplaySettings` and their neighbours). The
 * description is the projected content; the class inputs are the small ways
 * those rows differ.
 */
@Component({
  selector: 'qt-boxed-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CheckedInput],
  host: { class: 'block' },
  template: `
    <label [class]="boxClass()">
      <input
        type="checkbox"
        class="mt-1 qt-checkbox"
        [qtChecked]="checked()"
        [disabled]="disabled() || inapplicable()"
        (qtCheckedChange)="toggled.emit($event)"
      />
      <div class="flex-1">
        <div [class]="labelClass()">{{ label() }}</div>
        <div [class]="textClass()"><ng-content /></div>
      </div>
    </label>
  `,
})
export class BoxedToggle {
  readonly checked = input.required<boolean>();
  /** While a save is under way. */
  readonly disabled = input(false);
  /** Another setting makes this one mean nothing: drawn faded. */
  readonly inapplicable = input(false);
  readonly label = input.required<string>();
  readonly labelClass = input('font-medium');
  readonly textClass = input('qt-text-small');
  readonly toggled = output<boolean>();

  protected readonly boxClass = computed(
    () =>
      `${BOX} transition-colors ${this.inapplicable() ? 'opacity-50 cursor-not-allowed' : 'qt-hover-accent cursor-pointer'}`,
  );
}
