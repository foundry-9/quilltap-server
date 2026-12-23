'use client'

import { useCallback } from 'react'
import { getErrorMessage } from '@/lib/error-utils'
import { useDialogStateWithFileInput } from '@/hooks/useDialogState'
import type { ImportState, ImportStep, ImportPreviewUI } from '../types'
import { previewHasMemories } from '../utils'
import { selectAllInPreview } from '@/lib/ui/import-export/preview'
import { parseExportFile } from '@/lib/ui/import-export/read-export-file'
import type { ConflictStrategy } from '@/lib/export/types'
import { errorSentence } from '@/lib/api/contract/errors'

interface UseImportDataOptions {
  isOpen: boolean
  onSuccess?: () => void
}

interface UseImportDataReturn {
  state: ImportState
  fileInputRef: React.RefObject<HTMLInputElement | null>
  actions: {
    handleFileSelect: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>
    handleFileDrop: (event: React.DragEvent<HTMLDivElement>) => Promise<void>
    setConflictStrategy: (strategy: ConflictStrategy) => void
    setImportMemories: (value: boolean) => void
    toggleEntitySelection: (type: string, id: string) => void
    handleNext: () => Promise<void>
    handleBack: () => void
    handleImport: () => Promise<void>
    reset: () => void
  }
}

const initialState: ImportState = {
  step: 'file',
  selectedFile: null,
  exportData: null,
  preview: null,
  loadingPreview: false,
  conflictStrategy: 'skip',
  importMemories: false,
  selectedEntityIds: {},
  importing: false,
  importResult: null,
  error: null,
}

// Shared with the Angular app (5.0 port, lane L24).
export { selectAllInPreview }

export function useImportData({
  isOpen,
  onSuccess,
}: UseImportDataOptions): UseImportDataReturn {
  const { state, setState, reset, fileInputRef } = useDialogStateWithFileInput({
    isOpen,
    initialState,
  })

  const handleFileSelect = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      if (!file) return

      try {
        const exportData = await parseExportFile(file)

        setState((prev) => ({
          ...prev,
          selectedFile: file,
          exportData,
          error: null,
        }))
      } catch (error) {
        const message = getErrorMessage(error)
        console.error('Failed to parse import file', {
          context: 'useImportData',
          error: message,
        })
        setState((prev) => ({
          ...prev,
          error: message,
        }))
      }
    },
    [setState],
  )

  const handleFileDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.stopPropagation()

      const files = event.dataTransfer.files
      if (!files.length) return

      const file = files[0]

      try {
        const exportData = await parseExportFile(file)

        setState((prev) => ({
          ...prev,
          selectedFile: file,
          exportData,
          error: null,
        }))
      } catch (error) {
        const message = getErrorMessage(error)
        console.error('Failed to parse dropped file', {
          context: 'useImportData',
          error: message,
        })
        setState((prev) => ({
          ...prev,
          error: message,
        }))
      }
    },
    [setState],
  )

  const setConflictStrategy = useCallback((strategy: 'skip' | 'overwrite' | 'duplicate') => {
    setState((prev) => ({ ...prev, conflictStrategy: strategy as ConflictStrategy }))
  }, [setState])

  const setImportMemories = useCallback((value: boolean) => {
    setState((prev) => ({ ...prev, importMemories: value }))
  }, [setState])

  const toggleEntitySelection = useCallback((type: string, id: string) => {
    setState((prev) => {
      const selectedIds = prev.selectedEntityIds[type] || []
      const newSelectedIds = selectedIds.includes(id)
        ? selectedIds.filter((selectedId) => selectedId !== id)
        : [...selectedIds, id]

      return {
        ...prev,
        selectedEntityIds: {
          ...prev.selectedEntityIds,
          [type]: newSelectedIds,
        },
      }
    })
  }, [setState])

  const loadPreview = useCallback(
    async (file: File) => {
      setState((prev) => ({ ...prev, loadingPreview: true, error: null }))

      try {
        // Send the original file as FormData rather than re-serializing large JSON
        const formData = new FormData()
        formData.append('file', file)
        const response = await fetch('/api/v1/system/tools?action=import-preview', {
          method: 'POST',
          body: formData,
        })

        if (!response.ok) {
          const data = await response.json()
          throw new Error(errorSentence(data) ?? 'Failed to load preview')
        }

        const preview: ImportPreviewUI = await response.json()

        // Auto-enable memory import when the export contains memories
        const hasMemories = previewHasMemories(preview)

        setState((prev) => ({
          ...prev,
          preview,
          loadingPreview: false,
          // Everything starts ticked, so "N of N" says what an untouched
          // import brings in; unticking is what the server honours (#267).
          selectedEntityIds: selectAllInPreview(preview),
          ...(hasMemories && { importMemories: true }),
        }))
      } catch (error) {
        const message = getErrorMessage(error)
        console.error('Failed to load preview', {
          context: 'useImportData',
          error: message,
        })
        setState((prev) => ({
          ...prev,
          loadingPreview: false,
          error: message,
        }))
      }
    },
    [setState],
  )

  const handleNext = useCallback(async () => {
    // Check if we can proceed before setting state
    if (state.step === 'file' && !state.exportData) {
      return
    }

    const currentStep = state.step
    let nextStep: ImportStep = currentStep

    // The options step's forward action is handleImport, not Next.
    switch (currentStep) {
      case 'file':
        nextStep = 'preview'
        break
      case 'preview':
        nextStep = 'options'
        break
      default:
        return
    }

    setState((prev) => ({ ...prev, step: nextStep }))

    // Load preview when moving to preview step
    // (A file is chosen and parsed together, so exportData implies selectedFile.)
    if (currentStep === 'file' && state.selectedFile) {
      await loadPreview(state.selectedFile)
    }
  }, [state.step, state.exportData, state.selectedFile, loadPreview, setState])

  const handleBack = useCallback(() => {
    setState((prev) => {
      let previousStep: ImportStep = prev.step

      switch (prev.step) {
        case 'preview':
          previousStep = 'file'
          break
        case 'options':
          previousStep = 'preview'
          break
        case 'error':
          previousStep = 'options'
          break
        default:
          return prev
      }

      return { ...prev, step: previousStep, error: null }
    })
  }, [setState])

  const handleImport = useCallback(async () => {
    // A file is chosen and parsed together, so exportData implies selectedFile.
    if (!state.exportData || !state.selectedFile) return

    setState((prev) => ({ ...prev, importing: true, error: null }))

    try {
      // Send the original file as FormData rather than re-serializing large JSON
      const formData = new FormData()
      formData.append('file', state.selectedFile)
      formData.append('options', JSON.stringify({
        selectedIds: state.selectedEntityIds,
        conflictStrategy: state.conflictStrategy,
        importMemories: state.importMemories,
      }))
      const response = await fetch('/api/v1/system/tools?action=import-execute', {
        method: 'POST',
        body: formData,
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(errorSentence(data) ?? 'Failed to import data')
      }

      const result = await response.json()

      setState((prev) => ({
        ...prev,
        step: 'complete',
        importing: false,
        importResult: result,
      }))

      onSuccess?.()
    } catch (error) {
      const message = getErrorMessage(error)
      console.error('Failed to import data', {
        context: 'useImportData',
        error: message,
      })
      setState((prev) => ({
        ...prev,
        step: 'error',
        importing: false,
        error: message,
      }))
    }
  }, [state.exportData, state.selectedFile, state.conflictStrategy, state.importMemories, state.selectedEntityIds, onSuccess, setState])

  return {
    state,
    fileInputRef,
    actions: {
      handleFileSelect,
      handleFileDrop,
      setConflictStrategy,
      setImportMemories,
      toggleEntitySelection,
      handleNext,
      handleBack,
      handleImport,
      reset,
    },
  }
}
