'use client'

import { useState, useCallback } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useChatSettingsMutation } from '@/hooks/useChatSettingsMutation'
import { RoleplayTemplate, TemplateFormData, INITIAL_FORM_DATA } from '../types'
import { templatePayload, templateToFormData, withFormattingHint } from '@/lib/ui/roleplay-templates/template-form'

export interface UseRoleplayTemplatesReturn {
  // Data
  templates: RoleplayTemplate[]
  defaultTemplateId: string | null

  // Loading states
  loading: boolean
  saving: boolean
  defaultSaving: boolean
  error: string | null
  /** A refused save, shown inside the open modal rather than behind it (#252). */
  saveError: string | null
  success: string | null

  // Modal states
  isModalOpen: boolean
  editingTemplate: RoleplayTemplate | null
  formData: TemplateFormData
  previewTemplate: RoleplayTemplate | null
  deleteConfirm: string | null

  // Modal handlers
  openCreateModal: () => void
  openEditModal: (template: RoleplayTemplate) => void
  closeModal: () => void
  setPreviewTemplate: (template: RoleplayTemplate | null) => void
  setDeleteConfirm: (id: string | null) => void
  setFormData: (data: TemplateFormData | ((prev: TemplateFormData) => TemplateFormData)) => void

  // API handlers
  handleDefaultTemplateChange: (templateId: string | null) => Promise<void>
  handleSave: () => Promise<void>
  handleDelete: (templateId: string) => Promise<void>
  handleCopyAsNew: (template: RoleplayTemplate) => void

  // Draft a kind-aware formatting paragraph from the current delimiters and
  // append it to the editable systemPrompt.
  appendFormattingHint: () => void
}

export function useRoleplayTemplates(): UseRoleplayTemplatesReturn {
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<RoleplayTemplate | null>(null)
  const [formData, setFormData] = useState<TemplateFormData>(INITIAL_FORM_DATA)

  // Preview modal state
  const [previewTemplate, setPreviewTemplate] = useState<RoleplayTemplate | null>(null)

  // Delete confirmation state
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)

  // The template list and the default pick, both from the shared cache.
  const queryClient = useQueryClient()
  const { data: templatesData, isLoading: loading } = useRoleplayTemplatesQuery<RoleplayTemplate>()
  const { data: defaultTemplateId = null } = useChatSettingsQuery(
    (settings) => settings.defaultRoleplayTemplateId ?? null,
  )
  const { save: saveChatSettings, saving: defaultSaving } = useChatSettingsMutation()

  const templates = templatesData ?? []

  const handleDefaultTemplateChange = async (templateId: string | null) => {
    setError(null)
    // The picker reads the shared settings row: the mutation writes it at
    // once and rolls it back (with a toast) if the server refuses.
    const ok = await saveChatSettings(
      { defaultRoleplayTemplateId: templateId },
      { failure: 'Failed to update default template' },
    )
    if (ok) {
      setSuccess('Default template updated successfully')
      setTimeout(() => setSuccess(null), 3000)
    }
  }

  const openCreateModal = () => {
    setSaveError(null)
    setEditingTemplate(null)
    setFormData(INITIAL_FORM_DATA)
    setIsModalOpen(true)
  }

  const openEditModal = (template: RoleplayTemplate) => {
    setSaveError(null)
    setEditingTemplate(template)
    setFormData(templateToFormData(template, template.name))
    setIsModalOpen(true)
  }

  const closeModal = () => {
    setSaveError(null)
    setIsModalOpen(false)
    setEditingTemplate(null)
    setFormData(INITIAL_FORM_DATA)
  }

  // Create (no id) or update (an id); either way the shared list is re-read.
  const saveMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string | null; payload: Record<string, unknown> }) =>
      apiFetch(id ? `/api/v1/roleplay-templates/${id}` : '/api/v1/roleplay-templates', {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.roleplayTemplates.all }),
  })
  const deleteMutation = useMutation({
    mutationFn: (templateId: string) =>
      apiFetch(`/api/v1/roleplay-templates/${templateId}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.roleplayTemplates.all }),
  })

  const handleSave = async () => {
    try {
      setSaving(true)
      setSaveError(null)

      const payload = templatePayload(formData)

      await saveMutation.mutateAsync({ id: editingTemplate?.id ?? null, payload })
      setSuccess(editingTemplate ? 'Template updated successfully' : 'Template created successfully')

      closeModal()
      setTimeout(() => setSuccess(null), 3000)
    } catch (err) {
      // The modal stays open, so the refusal is shown there.
      const message = apiErrorMessage(err, 'An error occurred')
      setSaveError(message)
      console.error('Error saving roleplay template:', message, err)
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (templateId: string) => {
    try {
      setSaving(true)
      setError(null)

      await deleteMutation.mutateAsync(templateId)
      setSuccess('Template deleted successfully')
      setDeleteConfirm(null)
      setTimeout(() => setSuccess(null), 3000)
    } catch (err) {
      const message = apiErrorMessage(err, 'An error occurred')
      setError(message)
      console.error('Error deleting roleplay template:', message, err)
    } finally {
      setSaving(false)
    }
  }

  const appendFormattingHint = useCallback(() => {
    setFormData(withFormattingHint)
  }, [])

  const handleCopyAsNew = (template: RoleplayTemplate) => {
    setSaveError(null)
    setEditingTemplate(null)
    setFormData(templateToFormData(template, `${template.name} (Copy)`))
    setIsModalOpen(true)
  }

  return {
    templates,
    defaultTemplateId,
    loading,
    saving,
    defaultSaving,
    error,
    saveError,
    success,
    isModalOpen,
    editingTemplate,
    formData,
    previewTemplate,
    deleteConfirm,
    openCreateModal,
    openEditModal,
    closeModal,
    setPreviewTemplate,
    setDeleteConfirm,
    setFormData,
    handleDefaultTemplateChange,
    handleSave,
    handleDelete,
    handleCopyAsNew,
    appendFormattingHint,
  }
}
