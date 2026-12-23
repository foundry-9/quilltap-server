'use client'

import { useReducer, useCallback } from 'react'
// The wizard's state, reducer and step order live in
// `lib/ui/first-run/wizard-state.ts`, which the Angular app shares (5.0 port).
import { INITIAL_WIZARD_STATE, WIZARD_STEPS, wizardReducer } from '@/lib/ui/first-run/wizard-state'

export {
  INITIAL_WIZARD_STATE,
  STEP_LABELS,
  WIZARD_STEPS,
  providersWithCapability,
  wizardReducer,
} from '@/lib/ui/first-run/wizard-state'
export type {
  ApiKeyEntry,
  TestStatus,
  WizardAction,
  WizardState,
  WizardStep,
} from '@/lib/ui/first-run/wizard-state'
export { EXISTING_KEY_MASK } from '@/lib/ui/first-run/types'
export type { ChatConfig, CheapConfig, EmbeddingConfig, ImageConfig, ProviderInfo } from '@/lib/ui/first-run/types'

export function useProviderWizardState() {
  const [state, dispatch] = useReducer(wizardReducer, INITIAL_WIZARD_STATE)

  const currentStepIndex = WIZARD_STEPS.indexOf(state.currentStep)

  const goNext = useCallback(() => {
    const nextIndex = currentStepIndex + 1
    if (nextIndex < WIZARD_STEPS.length) {
      dispatch({ type: 'SET_STEP', step: WIZARD_STEPS[nextIndex] })
    }
  }, [currentStepIndex])

  const goBack = useCallback(() => {
    const prevIndex = currentStepIndex - 1
    if (prevIndex >= 0) {
      dispatch({ type: 'SET_STEP', step: WIZARD_STEPS[prevIndex] })
    }
  }, [currentStepIndex])

  const canGoBack = currentStepIndex > 0
  const isLastStep = currentStepIndex === WIZARD_STEPS.length - 1

  return {
    state,
    dispatch,
    goNext,
    goBack,
    canGoBack,
    isLastStep,
    currentStepIndex,
  }
}
