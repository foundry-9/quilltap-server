'use client'

/**
 * The avatar picker: the Library in pick mode (`LibraryPickerModal`) over a
 * character's (or persona's) own pictures — its Photo Album and its Avatar
 * Rolls — with an "All photos" choice (My Photos), not every picture in the
 * instance (refactor 4.17 spec 7 §5.10 and §8 point 17). Without a character
 * (the Profile page's avatar) it shows All photos alone.
 *
 * Choosing a picture is opening it. A roll is promoted through its own
 * action, which copies it into the album first, so the portrait names the
 * album copy. **Import Image** adds a picture (upload, web address or AI) and
 * files it where the picker can show it: the character's album, or, with no
 * character, My Photos.
 *
 * @module components/images/AvatarPicker
 */

import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { LibraryPickerModal, type LibraryPickerChoice } from '@/components/library/LibraryPickerModal'
import type { LibraryEntry } from '@/components/library/useLibrarySource'
import { ImageUploadDialog } from './image-upload-dialog'
import { avatarRollsView, characterAlbumView, photosView, pickerView } from '@/lib/library/views'
import { apiFetch, apiErrorMessage } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showErrorToast, showSuccessToast } from '@/lib/toast'

export interface AvatarPickerProps {
  isOpen: boolean
  onClose: () => void
  /** Use this stored file (a link id) as the avatar; an empty string clears it. */
  onSelect: (linkId: string) => void | Promise<void>
  /** The character (or persona) whose album and rolls are shown; absent for the Profile page. */
  characterId?: string | null
  /** Offer Clear Avatar (there is an avatar to clear). */
  canClear?: boolean
  /** Told when a picture became the avatar through a ⋮ menu inside the picker. */
  onAvatarChange?: () => void
  /** The choice to open on (`album`, `rolls` or `all`). */
  initialChoice?: string
}

/** The picker's choices: the album, the rolls and All photos for a character; All photos alone otherwise. */
export function avatarPickerChoices(characterId: string | null | undefined): LibraryPickerChoice[] {
  const all: LibraryPickerChoice = { key: 'all', label: 'All photos', view: pickerView(photosView()) }
  if (!characterId) return [all]
  return [
    { key: 'album', label: 'Photo Album', view: pickerView(characterAlbumView(characterId)) },
    { key: 'rolls', label: 'Avatar Rolls', view: pickerView(avatarRollsView(characterId)) },
    all,
  ]
}

/**
 * File pictures just added (an upload, an import, a generation) where the
 * avatar picker shows them: the character's album, or, with no character,
 * My Photos. Throws when one could not be filed.
 */
export async function fileForAvatarPicker(characterId: string | null | undefined, linkIds: readonly string[]): Promise<void> {
  for (const linkId of linkIds) {
    await apiFetch(characterId ? `/api/v1/characters/${encodeURIComponent(characterId)}/photos` : '/api/v1/photos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkId }),
    })
  }
}

export function AvatarPicker({ isOpen, onClose, onSelect, characterId, canClear = false, onAvatarChange, initialChoice }: AvatarPickerProps) {
  const queryClient = useQueryClient()
  const [importing, setImporting] = useState(false)
  const [importedKey, setImportedKey] = useState<string | undefined>(undefined)
  const initialKey = importedKey ?? initialChoice
  const choices = useMemo(() => avatarPickerChoices(characterId), [characterId])

  const pick = async (entry: LibraryEntry): Promise<void> => {
    try {
      if (characterId && entry.roll) {
        // A roll becomes the portrait through its own action: it is kept in
        // the album first, and the portrait names the album copy.
        const result = await apiFetch<{ linkId: string }>(
          `/api/v1/characters/${encodeURIComponent(characterId)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=set-avatar`,
          { method: 'POST' },
        )
        await onSelect(result.linkId)
        return
      }
      await onSelect(entry.id)
    } catch (error) {
      showErrorToast(apiErrorMessage(error, 'The avatar could not be set'))
    }
  }

  /** File what was imported where the picker shows it, then show it there. */
  const fileImported = async (linkIds: string[]): Promise<void> => {
    if (linkIds.length === 0) return
    try {
      await fileForAvatarPicker(characterId, linkIds)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.photos.all }),
        ...(characterId ? [queryClient.invalidateQueries({ queryKey: queryKeys.characters.photos(characterId) })] : []),
      ])
      setImportedKey(characterId ? 'album' : 'all')
      showSuccessToast(
        characterId
          ? 'Filed in the photo album. Choose it to make it the avatar.'
          : 'Filed in My Photos. Choose it to make it the avatar.',
      )
    } catch (error) {
      showErrorToast(apiErrorMessage(error, 'The picture was added but could not be filed for the picker'))
    }
  }

  return (
    <>
      <LibraryPickerModal
        isOpen={isOpen}
        onClose={onClose}
        title="Select Avatar"
        subtitle="Choose a picture to use as the avatar."
        choices={choices}
        initialKey={initialKey}
        onPick={(entry) => void pick(entry)}
        onAvatarChange={onAvatarChange}
        headerActions={
          <button type="button" onClick={() => setImporting(true)} className="qt-button qt-button-primary">
            Import Image
          </button>
        }
        footerStart={
          canClear ? (
            <button
              type="button"
              onClick={() => {
                void onSelect('')
                onClose()
              }}
              className="qt-button qt-button-ghost"
            >
              Clear Avatar
            </button>
          ) : null
        }
      />
      <ImageUploadDialog
        isOpen={importing}
        onClose={() => setImporting(false)}
        onSuccess={(linkIds) => void fileImported(linkIds)}
        contextType={characterId ? 'CHARACTER' : undefined}
        contextId={characterId ?? undefined}
        generateOrientation="portrait"
      />
    </>
  )
}
