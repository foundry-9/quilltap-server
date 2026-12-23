'use client'

import { useEffect, useCallback, useState } from 'react'
import { WizardLayout, WizardNav } from './WizardLayout'
import { useProviderWizardState } from './useProviderWizardState'
import { loadExistingConfig } from './wizard-api'
// The steps' words, the preload and the rule for Next are shared with the
// Angular app (5.0 port).
import { STEP_TITLES, canLeaveStep, preloadedWizardState } from '@/lib/ui/first-run/wizard-state'
import { ProviderSelectionStep } from './steps/ProviderSelectionStep'
import { ApiKeyEntryStep } from './steps/ApiKeyEntryStep'
import { ModelSelectionStep } from './steps/ModelSelectionStep'
import { EmbeddingProviderStep } from './steps/EmbeddingProviderStep'
import { ImageProviderStep } from './steps/ImageProviderStep'
import { TestConfirmStep } from './steps/TestConfirmStep'
import type { FirstRunStepNumber } from './FirstRunStep'

interface ProviderWizardProps {
  mode: 'setup' | 'settings'
  onComplete: () => void
  onCancel?: () => void
  /** First run's step line ("Step 3 of 3"); only the `/setup/providers` page passes it. */
  firstRunStep?: FirstRunStepNumber
}

/**
 * Multi-provider AI stack setup wizard.
 * Guides users through configuring API keys, selecting models, and creating profiles.
 */
export function ProviderWizard({ mode, onComplete, onCancel, firstRunStep }: ProviderWizardProps) {
  const {
    state,
    dispatch,
    goNext,
    goBack,
    canGoBack,
    isLastStep,
  } = useProviderWizardState()

  // The existing setup replaces the wizard's choices when it lands, so in
  // settings mode nothing is offered to choose until it has, or has failed.
  const [preloading, setPreloading] = useState(mode === 'settings')

  // In settings mode, load existing config on mount
  useEffect(() => {
    if (mode !== 'settings') return

    let cancelled = false
    const load = async () => {
      try {
        const config = await loadExistingConfig()

        if (cancelled) return

        dispatch({ type: 'LOAD_EXISTING_CONFIG', state: preloadedWizardState(config) })
      } catch (err) {
        console.error('[ProviderWizard] Failed to load existing config', err)
      } finally {
        if (!cancelled) setPreloading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [mode, dispatch])

  // Step-specific validation for the "Next" button
  const canProceed = canLeaveStep(state)

  const handleNext = useCallback(() => {
    if (!canProceed) return
    goNext()
  }, [canProceed, goNext])

  const handleSkip = useCallback(() => {
    if (state.currentStep === 'embedding') {
      dispatch({ type: 'SET_EMBEDDING_CONFIG', config: null })
    } else if (state.currentStep === 'image') {
      dispatch({ type: 'SET_IMAGE_CONFIG', config: null })
    }
    goNext()
  }, [state.currentStep, dispatch, goNext])

  const stepInfo = STEP_TITLES[state.currentStep]
  const isSkippable = state.currentStep === 'embedding' || state.currentStep === 'image'

  // Determine the appropriate step component
  const renderStep = () => {
    switch (state.currentStep) {
      case 'providers':
        return <ProviderSelectionStep state={state} dispatch={dispatch} preloading={preloading} />
      case 'api-keys':
        return <ApiKeyEntryStep state={state} dispatch={dispatch} />
      case 'models':
        return <ModelSelectionStep state={state} dispatch={dispatch} />
      case 'embedding':
        return <EmbeddingProviderStep state={state} dispatch={dispatch} />
      case 'image':
        return <ImageProviderStep state={state} dispatch={dispatch} />
      case 'confirm':
        return <TestConfirmStep state={state} dispatch={dispatch} onComplete={onComplete} />
      default:
        return null
    }
  }

  return (
    <WizardLayout
      currentStep={state.currentStep}
      firstRunStep={firstRunStep}
      title={stepInfo.title}
      subtitle={stepInfo.subtitle}
      footer={
        <WizardNav
          onBack={canGoBack ? goBack : (onCancel || undefined)}
          canGoBack={canGoBack || !!onCancel}
          onNext={!isLastStep ? handleNext : undefined}
          canGoNext={!isLastStep}
          nextDisabled={!canProceed}
                    showSkip={isSkippable}
          onSkip={isSkippable ? handleSkip : undefined}
          loading={state.saving}
        />
      }
    >
      {state.error && (
        <div className="qt-alert qt-alert-error text-sm mb-4">{state.error}</div>
      )}
      {renderStep()}
    </WizardLayout>
  )
}
