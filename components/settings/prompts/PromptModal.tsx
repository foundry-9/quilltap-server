'use client'

import { useId } from 'react'
import { PromptTemplate, TemplateFormData } from './types'
import { BaseModal } from '@/components/ui/BaseModal'
import { FormActions } from '@/components/ui/FormActions'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import MarkdownLexicalEditor from '@/components/markdown-editor/MarkdownLexicalEditor'

interface PromptModalProps {
  isOpen: boolean
  editingTemplate: PromptTemplate | null
  formData: TemplateFormData
  isSaving: boolean
  /** The form differs from what it opened with: a stray click must not lose it (#516). */
  dirty: boolean
  /** A refused save, shown inside the dialog where it can be seen (#252). */
  error?: string | null
  onClose: () => void
  onSave: () => void
  onFormChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
}

/**
 * Modal component for creating/editing a prompt template
 */
export function PromptModal({
  isOpen,
  editingTemplate,
  formData,
  isSaving,
  dirty,
  error,
  onClose,
  onSave,
  onFormChange,
}: PromptModalProps) {
  const id = useId()
  const isDisabled = !formData.name.trim() || !formData.content.trim()

  const handleContentChange = (value: string) => {
    onFormChange({
      target: { name: 'content', value },
    } as unknown as React.ChangeEvent<HTMLTextAreaElement>)
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={editingTemplate ? 'Edit Prompt' : 'Create Prompt'}
      maxWidth="4xl"
      dirty={dirty}
      footer={
        <FormActions
          onCancel={onClose}
          onSubmit={onSave}
          isLoading={isSaving}
          isDisabled={isDisabled}
          submitLabel={editingTemplate ? 'Save Changes' : 'Create Prompt'}
        />
      }
    >
      <div className="space-y-4">
        {error && <ErrorAlert message={error} />}

        {/* Name field */}
        <div>
          <label className="qt-label mb-1" htmlFor={`${id}-name`}>
            Name <span className="qt-text-destructive">*</span>
          </label>
          <input
            id={`${id}-name`}
            type="text"
            name="name"
            value={formData.name}
            onChange={onFormChange}
            maxLength={100}
            placeholder="My Custom Prompt"
            className="qt-input"
          />
          <p className="qt-text-xs mt-1">
            {formData.name.length}/100 characters
          </p>
        </div>

        {/* Description field */}
        <div>
          <label className="qt-label mb-1" htmlFor={`${id}-description`}>Description</label>
          <input
            id={`${id}-description`}
            type="text"
            name="description"
            value={formData.description}
            onChange={onFormChange}
            maxLength={500}
            placeholder="A brief description of what this prompt does"
            className="qt-input"
          />
          <p className="qt-text-xs mt-1">
            {formData.description.length}/500 characters
          </p>
        </div>

        {/* Content field */}
        <div>
          <label className="qt-label mb-1">
            Content <span className="qt-text-destructive">*</span>
          </label>
          <p className="qt-text-xs mb-2">
            Markdown is supported. Toggle the source view from the toolbar if you want to see or edit the raw markdown.
          </p>
          <MarkdownLexicalEditor
            value={formData.content}
            onChange={handleContentChange}
            remountKey={editingTemplate?.id ?? 'new'}
            namespace="PromptModal.content"
            ariaLabel="Prompt content"
            minHeight="18rem"
          />
        </div>
      </div>
    </BaseModal>
  )
}
