import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { firstRunStepLine, type FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step';

/**
 * The "Step N of 3" line of the first-run screens: the port of
 * `components/setup-wizard/FirstRunStep.tsx`. The count and the line are
 * `lib/ui/first-run/first-run-step.ts`, shared with React.
 */
@Component({
  selector: 'qt-first-run-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // A box: the provider step's card spaces its children with space-y-6.
  host: { class: 'block' },
  template: `<p class="qt-text-small qt-text-muted">{{ line() }}</p>`,
})
export class FirstRunStep {
  readonly step = input.required<FirstRunStepNumber>();

  protected readonly line = computed(() => firstRunStepLine(this.step()));
}
