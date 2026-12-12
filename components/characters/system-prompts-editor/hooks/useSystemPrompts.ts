'use client'

import { useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { usePromptTemplatesQuery } from '@/lib/hooks/use-profiles'
import { jsonEqual } from '@/lib/hooks/use-draft'
import {
  CharacterSystemPrompt,
  PromptTemplate,
  PromptFormData,
  INITIAL_FORM_DATA,
} from '../types'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

const EMPTY_TEMPLATES: PromptTemplate[] = []

export interface UseSystemPromptsReturn {
  // Data
  prompts: CharacterSystemPrompt[]
  templates: PromptTemplate[]

  // Loading states
  loading: boolean
  loadingTemplates: boolean
  saving: boolean
  error: string | null
  success: string | null

  // Modal states
  isModalOpen: boolean
  editingPrompt: CharacterSystemPrompt | null
  formData: PromptFormData
  /** The open dialog's form differs from what it opened with (#516). */
  isDirty: boolean
  previewPrompt: CharacterSystemPrompt | null
  deleteConfirm: string | null
  showImportModal: boolean

  // Data fetching
  fetchPrompts: () => Promise<void>
  fetchTemplates: () => Promise<void>

  // Modal handlers
  openCreateModal: () => void
  openEditModal: (prompt: CharacterSystemPrompt) => void
  openImportModal: () => void
  closeModal: () => void
  setPreviewPrompt: (prompt: CharacterSystemPrompt | null) => void
  setDeleteConfirm: (id: string | null) => void
  setShowImportModal: (show: boolean) => void
  setFormData: (data: PromptFormData | ((prev: PromptFormData) => PromptFormData)) => void

  // API handlers
  handleImport: (content: string, suggestedName: string) => void
  handleSave: () => Promise<void>
  handleDelete: (promptId: string) => Promise<void>
  handleSetDefault: (promptId: string) => Promise<void>
}

export function useSystemPrompts(
  characterId: string,
  onUpdate?: () => void
): UseSystemPromptsReturn {
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingPrompt, setEditingPrompt] = useState<CharacterSystemPrompt | null>(null)
  const [formData, setFormData] = useState<PromptFormData>(INITIAL_FORM_DATA)
  // What the dialog opened with, so a stray click cannot throw away the
  // difference (#516).
  const [openingFormData, setOpeningFormData] = useState<PromptFormData>(INITIAL_FORM_DATA)
  const isDirty = isModalOpen && !jsonEqual(formData, openingFormData)

  // Import modal state
  const [showImportModal, setShowImportModal] = useState(false)

  // Preview modal state
  const [previewPrompt, setPreviewPrompt] = useState<CharacterSystemPrompt | null>(null)

  // Delete confirmation state
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)

  const queryClient = useQueryClient()

  const { data: promptsData, isLoading: loading, refetch: mutatePrompts } = useQuery({
    queryKey: queryKeys.characters.prompts(characterId),
    queryFn: ({ signal }) =>
      apiFetch<{ prompts: CharacterSystemPrompt[] }>(`/api/v1/characters/${characterId}/prompts`, { signal }),
  })
  const prompts = promptsData?.prompts ?? []

  // The template list is read only once the import modal has been asked for;
  // each later open re-reads it.
  const [templatesWanted, setTemplatesWanted] = useState(false)
  const {
    data: templates = EMPTY_TEMPLATES,
    isLoading: loadingTemplates,
    refetch: refetchTemplates,
  } = usePromptTemplatesQuery<PromptTemplate>({ enabled: templatesWanted })

  const fetchPrompts = useCallback(async () => {
    await mutatePrompts()
  }, [mutatePrompts])

  const fetchTemplates = useCallback(async () => {
    if (!templatesWanted) {
      setTemplatesWanted(true)
      return
    }
    await refetchTemplates()
  }, [templatesWanted, refetchTemplates])

  const openCreateModal = () => {
    setEditingPrompt(null)
    // The server makes a character's first prompt the default.
    setFormData(INITIAL_FORM_DATA)
    setOpeningFormData(INITIAL_FORM_DATA)
    setIsModalOpen(true)
  }

  const openEditModal = (prompt: CharacterSystemPrompt) => {
    const opening = {
      name: prompt.name,
      content: prompt.content,
      isDefault: prompt.isDefault,
    }
    setEditingPrompt(prompt)
    setFormData(opening)
    setOpeningFormData(opening)
    setIsModalOpen(true)
  }

  const closeModal = () => {
    setIsModalOpen(false)
    setEditingPrompt(null)
    setFormData(INITIAL_FORM_DATA)
    setOpeningFormData(INITIAL_FORM_DATA)
  }

  const handleImport = (content: string, suggestedName: string) => {
    const opening = { name: suggestedName, content, isDefault: false }
    setFormData(opening)
    setOpeningFormData(opening)
    setShowImportModal(false)
    setIsModalOpen(true)
  }

  const handleSave = async () => {
    try {
      setSaving(true)
      setError(null)

      if (editingPrompt) {
        // Update existing prompt
        const res = await fetch(`/api/v1/characters/${characterId}/prompts/${editingPrompt.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData),
        })

        if (!res.ok) {
          const data = await res.json()
          throw new Error(errorSentence(data) ?? 'Failed to update prompt')
        }

        setSuccess('Prompt updated successfully')
      } else {
        // Create new prompt
        const res = await fetch(`/api/v1/characters/${characterId}/prompts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData),
        })

        if (!res.ok) {
          const data = await res.json()
          throw new Error(errorSentence(data) ?? 'Failed to create prompt')
        }

        setSuccess('Prompt created successfully')
      }

      closeModal()
      await fetchPrompts()
      onUpdate?.()
      setTimeout(() => setSuccess(null), 3000)
    } catch (err) {
      const message = getErrorMessage(err, 'An error occurred')
      setError(message)
      console.error('Error saving prompt', { error: message })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (promptId: string) => {
    try {
      setSaving(true)
      setError(null)

      const res = await fetch(`/api/v1/characters/${characterId}/prompts/${promptId}`, {
        method: 'DELETE',
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(errorSentence(data) ?? 'Failed to delete prompt')
      }

      setSuccess('Prompt deleted successfully')
      setDeleteConfirm(null)
      await fetchPrompts()
      onUpdate?.()
      setTimeout(() => setSuccess(null), 3000)
    } catch (err) {
      const message = getErrorMessage(err, 'An error occurred')
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (promptId: string) => {
    // Move the badge before the round trip, so the star reads as a switch
    // rather than a request. The refetch below confirms it; the catch rolls it
    // back by refetching the server's word.
    const previous = queryClient.getQueryData<{ prompts: CharacterSystemPrompt[] }>(
      queryKeys.characters.prompts(characterId)
    )
    queryClient.setQueryData<{ prompts: CharacterSystemPrompt[] }>(
      queryKeys.characters.prompts(characterId),
      (current) =>
        current
          ? { prompts: current.prompts.map((p) => ({ ...p, isDefault: p.id === promptId })) }
          : current
    )

    try {
      setSaving(true)
      setError(null)

      // The prompt's own route is what actually flips the flag. The character
      // PUT has no `update-prompt` action and its schema drops `isDefault`
      // outright, so the call that used to live here answered 200 and changed
      // nothing at all.
      const res = await fetch(`/api/v1/characters/${characterId}/prompts/${promptId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isDefault: true }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(errorSentence(data) ?? 'Failed to set default')
      }

      setSuccess('Default prompt updated')
      await fetchPrompts()
      onUpdate?.()
      setTimeout(() => setSuccess(null), 3000)
    } catch (err) {
      const message = getErrorMessage(err, 'An error occurred')
      if (previous) {
        queryClient.setQueryData(queryKeys.characters.prompts(characterId), previous)
      }
      await fetchPrompts()
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  return {
    prompts,
    templates,
    loading,
    loadingTemplates,
    saving,
    error,
    success,
    isModalOpen,
    editingPrompt,
    formData,
    isDirty,
    previewPrompt,
    deleteConfirm,
    showImportModal,
    fetchPrompts,
    fetchTemplates,
    openCreateModal,
    openEditModal,
    openImportModal: () => {
      void fetchTemplates()
      setShowImportModal(true)
    },
    closeModal,
    setPreviewPrompt,
    setDeleteConfirm,
    setShowImportModal,
    setFormData,
    handleImport,
    handleSave,
    handleDelete,
    handleSetDefault,
  }
}
