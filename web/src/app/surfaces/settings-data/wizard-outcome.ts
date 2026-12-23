import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { IconName } from '@/lib/icons/registry';

import { Icon } from '../../ui/icon';
import { ErrorBox } from './error-box';

/** A wizard's round mark and heading: it finished, or it failed and why. The port of `WizardErrorStep` and the head of `ImportCompleteStep`. */
@Component({
  selector: 'qt-data-wizard-outcome',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorBox, Icon],
  host: { class: 'block' },
  template: `
    <div class="space-y-4">
      <div class="flex flex-col items-center justify-center py-6">
        <div
          class="w-12 h-12 rounded-full flex items-center justify-center mb-4"
          [class]="failed() ? 'qt-bg-destructive/10' : 'qt-bg-success/10'"
        >
          <qt-icon
            [name]="failed() ? closeIcon : checkIcon"
            class="w-6 h-6"
            [class]="failed() ? 'qt-text-destructive' : 'qt-text-success'"
          />
        </div>
        <h3 class="qt-heading-4 qt-text">{{ title() }}</h3>
      </div>
      @if (error(); as message) {
        <qt-data-error-box [message]="message" />
      }
    </div>
  `,
})
export class WizardOutcome {
  readonly title = input.required<string>();
  readonly failed = input(false);
  readonly error = input<string | null>(null);

  protected readonly closeIcon: IconName = 'close';
  protected readonly checkIcon: IconName = 'check';
}
