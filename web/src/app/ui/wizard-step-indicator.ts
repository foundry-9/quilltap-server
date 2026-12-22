import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { Icon } from './icon';

export interface WizardIndicatorStep {
  key: string;
  label: string;
}

/**
 * Numbered step indicator shared by the wizards (the provider setup wizard,
 * Search & Replace, the SillyTavern import): circular step numbers with
 * labels, the current step ringed and earlier steps ticked. The port of
 * `WizardStepIndicator` (`components/ui/WizardStepIndicator.tsx`).
 *
 * @example
 * <qt-wizard-step-indicator [steps]="steps" [current]="stepIndex()" />
 */
@Component({
  selector: 'qt-wizard-step-indicator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <nav aria-label="Wizard progress" class="flex items-center justify-center gap-1 sm:gap-2 mb-6">
      @for (step of steps(); track step.key; let index = $index; let last = $last) {
        <div class="flex items-center">
          <div class="flex flex-col items-center">
            <div
              class="flex items-center justify-center w-8 h-8 rounded-full qt-label transition-colors"
              [class]="circleClass(index)"
              [attr.aria-current]="index === current() ? 'step' : null"
            >
              @if (index < current()) {
                <qt-icon name="check" class="w-4 h-4" />
              } @else {
                <ng-container>{{ index + 1 }}</ng-container>
              }
            </div>
            <span class="qt-text-xs mt-1 hidden sm:block" [class]="index === current() ? 'qt-text-primary font-medium' : 'qt-text-muted'">{{ step.label }}</span>
          </div>
          @if (!last) {
            <div class="w-6 sm:w-10 h-0.5 mx-1 transition-colors" [class]="index < current() ? 'qt-bg-primary' : 'qt-bg-muted'"></div>
          }
        </div>
      }
    </nav>
  `,
})
export class WizardStepIndicator {
  /** The steps to draw, in order. */
  readonly steps = input.required<ReadonlyArray<WizardIndicatorStep>>();
  /** Index into `steps` of the step in progress; earlier steps read as complete. */
  readonly current = input.required<number>();

  /** The look of one step's circle: ringed when current, filled when done, muted when still to come. */
  protected circleClass(index: number): string {
    if (index === this.current()) return 'qt-bg-primary/10 ring-2 qt-ring-brand qt-text-primary';
    if (index < this.current()) return 'qt-bg-primary qt-text-overlay';
    return 'qt-bg-muted qt-text-muted';
  }
}
