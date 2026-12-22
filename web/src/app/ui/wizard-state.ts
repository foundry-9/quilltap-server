import { computed, untracked, type Signal } from '@angular/core';

/** One step of a wizard. */
export interface WizardStepConfig<TStep extends string> {
  /** Steps that can be reached from this step with `goNext`. */
  next?: TStep[];
  /** The step `goBack` returns to. */
  prev?: TStep;
  /** Whether this is a terminal step (complete, error). */
  isTerminal?: boolean;
}

/** Options for `wizardState`. */
export interface WizardStateOptions<TStep extends string> {
  /** The step the wizard starts on. */
  initialStep: TStep;
  /** Every step and where it leads. */
  steps: Record<TStep, WizardStepConfig<TStep>>;
  /** Called when the step changes. */
  onStepChange?: (from: TStep, to: TStep) => void;
}

/** What `wizardState` returns. */
export interface WizardState<TStep extends string> {
  /** Go to the next step; name one when the step has several. */
  goNext: (targetStep?: TStep) => void;
  /** Go to the previous step. */
  goBack: () => void;
  /** Go straight to a step. */
  goTo: (step: TStep) => void;
  /** Whether the current step has a step to go back to. */
  readonly canGoBack: Signal<boolean>;
  /** Whether the current step has a step to go on to. */
  readonly canGoNext: Signal<boolean>;
  /** Whether the current step is a terminal step. */
  readonly isTerminal: Signal<boolean>;
  /** Go back to the initial step. */
  resetStep: () => void;
  /** The step before a given step. */
  getPrevStep: (step: TStep) => TStep | undefined;
  /** The steps after a given step. */
  getNextSteps: (step: TStep) => TStep[];
}

/**
 * The navigation of a wizard, a dialog in several steps: the port of
 * `useWizardState` (`hooks/useWizardState.ts`). It handles linear and
 * branching flows, previous and next, and terminal steps (complete, error).
 *
 * The step itself is kept by the caller, usually as a field of a
 * `dialogState`: `currentStep` reads it and `setStep` writes it.
 *
 * @example
 * type ExportStep = 'type' | 'select' | 'options' | 'exporting' | 'complete' | 'error';
 *
 * protected readonly dialog = dialogState({ isOpen: this.open, initialState: { step: 'type' as ExportStep } });
 * protected readonly wizard = wizardState<ExportStep>(
 *   {
 *     initialStep: 'type',
 *     steps: {
 *       type: { next: ['select'] },
 *       select: { prev: 'type', next: ['options', 'exporting'] },
 *       options: { prev: 'select', next: ['exporting'] },
 *       exporting: { next: ['complete', 'error'] },
 *       complete: { isTerminal: true },
 *       error: { prev: 'options', isTerminal: true },
 *     },
 *   },
 *   () => this.dialog.state().step,
 *   (step) => this.dialog.setField('step', step),
 * );
 * // this.wizard.goNext()           goes to the first 'next' step
 * // this.wizard.goNext('options')  goes to that step
 * // this.wizard.goBack()           goes to the 'prev' step
 */
export function wizardState<TStep extends string>(
  options: WizardStateOptions<TStep>,
  currentStep: () => TStep,
  setStep: (step: TStep) => void,
): WizardState<TStep> {
  const { initialStep, steps, onStepChange } = options;

  const stepConfig = computed<WizardStepConfig<TStep> | undefined>(() => steps[currentStep()]);

  const goTo = (step: TStep) => {
    const prevStep = untracked(currentStep);
    setStep(step);
    onStepChange?.(prevStep, step);
  };

  const goNext = (targetStep?: TStep) => {
    const nextSteps = untracked(stepConfig)?.next;
    if (!nextSteps || nextSteps.length === 0) return;

    if (targetStep) {
      // A named target must be one of the steps this one leads to.
      if (!nextSteps.includes(targetStep)) return;
      goTo(targetStep);
    } else {
      goTo(nextSteps[0]);
    }
  };

  const goBack = () => {
    const prevStep = untracked(stepConfig)?.prev;
    if (!prevStep) return;
    goTo(prevStep);
  };

  return {
    goNext,
    goBack,
    goTo,
    canGoBack: computed(() => stepConfig()?.prev !== undefined),
    canGoNext: computed(() => (stepConfig()?.next?.length ?? 0) > 0),
    isTerminal: computed(() => stepConfig()?.isTerminal ?? false),
    resetStep: () => setStep(initialStep),
    getPrevStep: (step: TStep) => steps[step]?.prev,
    getNextSteps: (step: TStep) => steps[step]?.next ?? [],
  };
}
