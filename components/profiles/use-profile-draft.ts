'use client'

/**
 * A profile editor's draft: the form's copy of the profile it opened with,
 * held in `useDraft` (`lib/hooks/use-draft.ts`) so `dirty` is the draft
 * against that opening value (#516) and a refetch never overwrites what is
 * being typed (#170). Every kind's editor holds its fields here.
 *
 * `opening` must be stable for the editor's life (compute it once, with
 * `useState(() => …)`): the editor is mounted per opening, and its opening
 * value already carries anything chosen for the user on the way in (a
 * provider from a card, the only key a provider has), so those are not
 * changes.
 *
 * @module components/profiles/use-profile-draft
 */

import { useCallback } from 'react'
import { useDraft, type SetDraft } from '@/lib/hooks/use-draft'

export interface ProfileDraft<T extends object> {
  formData: T
  setFormData: SetDraft<T>
  setField: <K extends keyof T>(name: K, value: T[K]) => void
  /** A change event from an input named after a field: a checkbox sets a boolean, anything else the text. */
  handleChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void
  /** Discard the draft and take the opening value again. */
  resetForm: () => void
  /** The draft differs from the opening value. */
  dirty: boolean
}

export function useProfileDraft<T extends object>(opening: T): ProfileDraft<T> {
  const [formData, setFormData, { dirty, reset }] = useDraft<T>(opening)

  const setField = useCallback(
    <K extends keyof T>(name: K, value: T[K]) => {
      setFormData((prev) => ({ ...prev, [name]: value }))
    },
    [setFormData],
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      const target = e.target
      const value = target.type === 'checkbox' ? (target as HTMLInputElement).checked : target.value
      setFormData((prev) => ({ ...prev, [target.name]: value }))
    },
    [setFormData],
  )

  return { formData, setFormData, setField, handleChange, resetForm: reset, dirty }
}
