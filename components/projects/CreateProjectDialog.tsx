'use client'

import { useId, useState } from 'react'
/**
 * Create Project Dialog
 *
 * Modal dialog for creating a new project. Renders through BaseModal so it
 * portals to document.body and overlays everything, rather than getting trapped
 * in the qt-page-container stacking context.
 */

import { BaseModal } from '@/components/ui/BaseModal'

interface CreateProjectDialogProps {
  open: boolean
  onClose: () => void
  onSubmit: (name: string, description: string | null) => void
}

const FORM_ID = 'create-project-form'

export function CreateProjectDialog({ open, onClose, onSubmit }: CreateProjectDialogProps) {
  const fieldId = useId()
  // The fields are uncontrolled, so the dialog notes that something was typed
  // instead of comparing values; a stray click must not throw it away (#516).
  // Each opening starts clean: BaseModal renders nothing while closed, so the
  // fields themselves are new every time.
  const [typed, setTyped] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTyped(false)
  }
  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const name = formData.get('name') as string
    const description = formData.get('description') as string

    onSubmit(name, description || null)
  }

  return (
    <BaseModal
      isOpen={open}
      onClose={onClose}
      title="Create Project"
      maxWidth="md"
      dirty={typed}
      footer={
        <>
          <button type="button" onClick={onClose} className="qt-button-secondary">
            Cancel
          </button>
          <button type="submit" form={FORM_ID} className="qt-button-primary">
            Create
          </button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={handleSubmit} onInput={() => setTyped(true)}>
        <div className="mb-4">
          <label htmlFor={`${fieldId}-f0`} className="qt-label mb-2 block">Name</label>
          <input
            id={`${fieldId}-f0`}
            type="text"
            name="name"
            required
            maxLength={100}
            placeholder="My Project"
            className="qt-input"
          />
        </div>
        <div>
          <label htmlFor={`${fieldId}-f1`} className="qt-label mb-2 block">Description (optional)</label>
          <textarea
            id={`${fieldId}-f1`}
            name="description"
            maxLength={2000}
            rows={3}
            placeholder="What is this project about?"
            className="qt-textarea"
          />
        </div>
      </form>
    </BaseModal>
  )
}
