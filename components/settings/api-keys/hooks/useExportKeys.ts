'use client'

import { useCallback } from 'react'
import { getErrorMessage } from '@/lib/error-utils'
import { triggerDownload } from '@/lib/download-utils'
import { useDialogState } from '@/hooks/useDialogState'
import { useWizardState } from '@/hooks/useWizardState'
import type { ExportState, ExportFile, ExportStep } from '../types'
import { errorSentence } from '@/lib/api/contract/errors'
import { INITIAL_EXPORT_STATE, exportPassphraseError, exportPassphraseIsValid } from '@/lib/ui/api-keys'

interface UseExportKeysOptions {
  isOpen: boolean
  onSuccess?: () => void
}

interface UseExportKeysReturn {
  state: ExportState
  isValid: boolean
  passphraseError: string | null
  actions: {
    setPassphrase: (value: string) => void
    setPassphraseConfirm: (value: string) => void
    handleExport: () => Promise<void>
    reset: () => void
  }
}

export function useExportKeys({
  isOpen,
  onSuccess,
}: UseExportKeysOptions): UseExportKeysReturn {
  const { state, setState, reset } = useDialogState({
    isOpen,
    initialState: INITIAL_EXPORT_STATE,
  })

  // Wizard step configuration
  const wizard = useWizardState<ExportStep>(
    {
      initialStep: 'passphrase',
      steps: {
        passphrase: { next: ['exporting'] },
        exporting: { next: ['complete', 'error'] },
        complete: { isTerminal: true },
        error: { prev: 'passphrase', isTerminal: true },
      },
    },
    state.step,
    (step) => setState((prev) => ({ ...prev, step }))
  )

  // Validate passphrase
  const passphraseError = exportPassphraseError(state)
  const isValid = exportPassphraseIsValid(state)

  const setPassphrase = useCallback((value: string) => {
    setState((prev) => ({ ...prev, passphrase: value, error: null }))
  }, [setState])

  const setPassphraseConfirm = useCallback((value: string) => {
    setState((prev) => ({ ...prev, passphraseConfirm: value, error: null }))
  }, [setState])

  const handleExport = useCallback(async () => {
    if (!isValid) return

    // Use wizard for step navigation, setState for other state
    wizard.goTo('exporting')
    setState((prev) => ({ ...prev, exporting: true, error: null }))

    try {

      const response = await fetch('/api/v1/api-keys?action=export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: state.passphrase }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(errorSentence(data) ?? 'Failed to export API keys')
      }

      const exportFile: ExportFile = await response.json()

      // Trigger file download
      const blob = new Blob([JSON.stringify(exportFile, null, 2)], {
        type: 'application/json',
      })
      const filename = `quilltap-api-keys-${new Date().toISOString().split('T')[0]}.json`
      await triggerDownload(blob, filename)


      wizard.goTo('complete')
      setState((prev) => ({ ...prev, exporting: false }))
      onSuccess?.()
    } catch (error) {
      const message = getErrorMessage(error)
      console.error('Failed to export API keys', { context: 'useExportKeys', error: message })
      wizard.goTo('error')
      setState((prev) => ({ ...prev, exporting: false, error: message }))
    }
  }, [isValid, state.passphrase, wizard, onSuccess, setState])

  return {
    state,
    isValid,
    passphraseError,
    actions: {
      setPassphrase,
      setPassphraseConfirm,
      handleExport,
      reset,
    },
  }
}
