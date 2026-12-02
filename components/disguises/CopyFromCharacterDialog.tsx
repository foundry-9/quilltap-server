'use client'

/**
 * *Copy from a Character…* — fill a new disguise from a real character's
 * outward fields: name, aliases, pronouns, age, identity, description,
 * physical description and its image prompts. A one-time copy with no live
 * link: later edits to either leave the other alone. Give it a new name to
 * make a false name over the character's own face (D62).
 *
 * On success the new disguise opens in the editor.
 *
 * @module components/disguises/CopyFromCharacterDialog
 */

import { useId, useState } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { DISGUISE_NAME_MAX, type DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import type { DisguiseContainer } from '@/lib/disguises/container'
import type { CatalogueCharacter } from '@/lib/hooks/use-container-catalogue'
import type { DisguiseActions } from './hooks/useDisguiseActions'
import { describeDisguiseRefusal } from './hooks/useDisguiseActions'

interface CopyFromCharacterDialogProps {
  container: DisguiseContainer
  containerLabel: string
  /** The folder the copy is filed in. */
  folder: string
  characters: CatalogueCharacter[]
  actions: Pick<DisguiseActions, 'mutations'>
  onClose: () => void
  onCopied: (disguise: DisguiseWithOrigin) => void
}

export function CopyFromCharacterDialog({
  container,
  containerLabel,
  folder,
  characters,
  actions,
  onClose,
  onCopied,
}: CopyFromCharacterDialogProps) {
  const fieldId = useId()
  const [characterId, setCharacterId] = useState('')
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  const copy = async () => {
    if (!characterId) return
    setSaving(true)
    try {
      const trimmed = name.trim()
      const disguise = await actions.mutations.copyFromCharacter(container, {
        characterId,
        ...(trimmed ? { name: trimmed } : {}),
        ...(folder ? { folder } : {}),
      })
      showSuccessToast(`"${disguise.name}" is cut and stitched`)
      onCopied(disguise)
    } catch (error) {
      showErrorToast(describeDisguiseRefusal(error, 'The character would not be copied'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title="Copy from a Character"
      maxWidth="lg"
      closeOnClickOutside={!saving}
      footer={(
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="qt-button-secondary qt-button-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button
            type="button"
            className="qt-button-primary qt-button-sm"
            onClick={() => void copy()}
            disabled={saving || !characterId}
          >
            {saving ? 'Copying…' : 'Copy'}
          </button>
        </div>
      )}
    >
      <div className="space-y-3">
        <p className="qt-text-small qt-text-secondary">
          A tailor&rsquo;s copy of a character&rsquo;s outward particulars — name, aliases, pronouns, age, identity,
          description and physical description — made once, with no thread left between them. Give it a new name to
          wear their own face under a false one. It will hang in {containerLabel}.
        </p>

        <div className="space-y-1">
          <label className="text-sm qt-text" htmlFor={`${fieldId}-character`}>Character</label>
          <select
            id={`${fieldId}-character`}
            className="qt-select qt-select-sm w-full"
            value={characterId}
            disabled={saving}
            onChange={(e) => setCharacterId(e.target.value)}
          >
            <option value="">Choose a character</option>
            {characters.map((character) => (
              <option key={character.id} value={character.id}>{character.name}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-sm qt-text" htmlFor={`${fieldId}-name`}>New name (optional)</label>
          <input
            id={`${fieldId}-name`}
            type="text"
            className="qt-input qt-input-sm w-full"
            value={name}
            maxLength={DISGUISE_NAME_MAX}
            disabled={saving}
            placeholder="Leave empty to keep the character's own"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
    </BaseModal>
  )
}
