import { Injectable, computed, signal } from '@angular/core';

import {
  INITIAL_WIZARD_STATE,
  WIZARD_STEPS,
  canLeaveStep,
  wizardReducer,
  type WizardAction,
  type WizardState,
} from '@/lib/ui/first-run/wizard-state';

/**
 * One run of the provider setup wizard: the port of `useProviderWizardState`
 * (`components/setup-wizard/useProviderWizardState.ts`). The reducer, the step
 * order and the rule for Next are `lib/ui/first-run/wizard-state.ts`, shared
 * with React.
 *
 * `qt-provider-wizard` provides one for itself and its steps, so what a step
 * holds outlives the step and dies with the wizard. A typed API key is held
 * here and nowhere else in the page: never in the query cache or a log.
 */
@Injectable()
export class ProviderWizardState {
  private readonly current = signal<WizardState>(INITIAL_WIZARD_STATE);
  readonly state = this.current.asReadonly();

  readonly stepIndex = computed(() => WIZARD_STEPS.indexOf(this.state().currentStep));
  readonly canGoBack = computed(() => this.stepIndex() > 0);
  readonly isLastStep = computed(() => this.stepIndex() === WIZARD_STEPS.length - 1);
  readonly canProceed = computed(() => canLeaveStep(this.state()));

  dispatch(action: WizardAction): void {
    this.current.update((state) => wizardReducer(state, action));
  }

  goNext(): void {
    this.goTo(this.stepIndex() + 1);
  }

  goBack(): void {
    this.goTo(this.stepIndex() - 1);
  }

  private goTo(index: number): void {
    const step = WIZARD_STEPS[index];
    if (step) this.dispatch({ type: 'SET_STEP', step });
  }
}
