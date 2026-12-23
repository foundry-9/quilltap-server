import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step';
import { STEP_LABELS, WIZARD_STEPS, type WizardStep } from '@/lib/ui/first-run/wizard-state';

import { FirstRunStep } from '../../startup/first-run-step';
import { WizardStepIndicator } from '../../ui/wizard-step-indicator';

const INDICATOR_STEPS = WIZARD_STEPS.map((step) => ({ key: step, label: STEP_LABELS[step] }));

/**
 * The provider setup wizard's centred card: the step indicator, the step's
 * title, its content, and the footer (`[wizardFooter]`). The port of
 * `WizardLayout` (`components/setup-wizard/WizardLayout.tsx`).
 */
@Component({
  selector: 'qt-wizard-layout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep, WizardStepIndicator],
  host: { class: 'contents' },
  template: `
    <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div class="qt-card max-w-2xl w-full p-6 space-y-6">
        @if (firstRunStep(); as step) {
          <qt-first-run-step [step]="step" />
        }
        <qt-wizard-step-indicator [steps]="steps" [current]="current()" />

        <div>
          <h1 class="qt-heading-2">{{ title() }}</h1>
          <p class="qt-text-muted mt-1">{{ subtitle() }}</p>
        </div>

        <div class="min-h-[300px]"><ng-content /></div>

        <div class="pt-4 border-t qt-border-default"><ng-content select="[wizardFooter]" /></div>
      </div>
    </div>
  `,
})
export class WizardLayout {
  readonly currentStep = input.required<WizardStep>();
  readonly title = input.required<string>();
  readonly subtitle = input.required<string>();
  /** First run's step line, drawn above the wizard's own steps; absent outside first run. */
  readonly firstRunStep = input<FirstRunStepNumber>();

  protected readonly steps = INDICATOR_STEPS;
  protected readonly current = computed(() => WIZARD_STEPS.indexOf(this.currentStep()));
}

/** The footer's Back, Skip and Next. The port of `WizardNav` in the same React file. */
@Component({
  selector: 'qt-wizard-nav',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="flex items-center justify-between">
      <div>
        @if (showBack()) {
          <button type="button" class="qt-button-secondary" [disabled]="loading()" (click)="back.emit()">Back</button>
        }
      </div>
      <div class="flex items-center gap-2">
        @if (showSkip()) {
          <button type="button" class="qt-button-secondary" [disabled]="loading()" (click)="skipped.emit()">Skip</button>
        }
        @if (showNext()) {
          <button type="button" class="qt-button-primary" [disabled]="nextDisabled() || loading()" (click)="next.emit()">
            Next
          </button>
        }
      </div>
    </div>
  `,
})
export class WizardNav {
  readonly showBack = input(false);
  readonly showSkip = input(false);
  readonly showNext = input(false);
  readonly nextDisabled = input(false);
  /** The wizard is saving: nothing here may be pressed. */
  readonly loading = input(false);

  readonly back = output<void>();
  readonly skipped = output<void>();
  readonly next = output<void>();
}
