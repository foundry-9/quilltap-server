'use client'

import { useState, useCallback } from 'react'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { triggerDownload } from '@/lib/download-utils'
import { copyImageToClipboard } from '@/lib/clipboard-utils'
import { useShare } from '@/hooks/useShare'
import type { ImageData, Character, EntityType, CharacterGalleryLink } from '../types'
import { errorSentence } from '@/lib/api/contract/errors'
import type { CharacterPhotoSavedResponse } from '@/lib/api/contract/responses/characters'
import { getErrorMessage } from '@/lib/error-utils'
import { deleteStoredFileRequest } from '@/components/library/stored-file-delete'

interface UseImageActionsReturn {
  characterGalleryLinks: CharacterGalleryLink[]
  savingToGalleryFor: Set<string>
  settingAvatar: Set<string>
  addToCharacterGallery: (characterId: string) => Promise<void>
  removeFromCharacterGallery: (characterId: string) => Promise<void>
  setAsAvatar: (entityType: EntityType, entityId: string) => Promise<void>
  handleDownload: () => Promise<void>
  handleCopyToClipboard: () => Promise<void>
  /** Whether this picture can go to the share sheet here; hide the control when false. */
  canShare: boolean
  /** Share the picture. `source` is the pressed control, which the share menu opens under. */
  handleShare: (source?: Element | null) => Promise<void>
  handleSaveToGallery: () => Promise<void>
  savingToGallery: boolean
  updateCharacterGalleryLinks: (links: CharacterGalleryLink[]) => void
}

export function useImageActions(
  image: ImageData,
  characters: Character[],
  onAvatarSet?: () => void
): UseImageActionsReturn {
  const [characterGalleryLinks, setCharacterGalleryLinks] = useState<CharacterGalleryLink[]>([])
  const [savingToGalleryFor, setSavingToGalleryFor] = useState<Set<string>>(new Set())
  const [settingAvatar, setSettingAvatar] = useState<Set<string>>(new Set())
  const [savingToGallery, setSavingToGallery] = useState(false)
  const share = useShare()

  const updateCharacterGalleryLinks = useCallback((links: CharacterGalleryLink[]) => {
    setCharacterGalleryLinks(links)
  }, [])

  const addToCharacterGallery = useCallback(
    async (characterId: string) => {
      try {
        setSavingToGalleryFor((prev) => new Set(prev).add(characterId))

        // The picture as a stored file: its link id where the viewer was
        // given one, else its id (a link id from 4.17, or an older
        // `files.id`); the route resolves either.
        const payload = { linkId: image.linkId ?? image.id }
        const response = await fetch(`/api/v1/characters/${characterId}/photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })

        if (!response.ok) {
          const data = await response.json().catch(() => ({}))
          throw new Error(errorSentence(data) ?? 'Failed to save to photo album')
        }

        const data = (await response.json()) as CharacterPhotoSavedResponse
        const character = characters.find((c) => c.id === characterId)

        setCharacterGalleryLinks((prev) => [
          ...prev,
          {
            characterId,
            characterName: character?.name ?? 'Character',
            linkId: data.linkId,
          },
        ])
        showSuccessToast(`Saved to ${character?.name ?? 'character'}'s photo album`)
      } catch (error) {
        const errorMessage = getErrorMessage(error, 'Failed to save to photo album')
        console.error('Save to character gallery failed', { characterId, error: errorMessage })
        showErrorToast(errorMessage)
      } finally {
        setSavingToGalleryFor((prev) => {
          const newSet = new Set(prev)
          newSet.delete(characterId)
          return newSet
        })
      }
    },
    [image.id, image.linkId, characters]
  )

  const removeFromCharacterGallery = useCallback(
    async (characterId: string) => {
      const link = characterGalleryLinks.find((l) => l.characterId === characterId)
      if (!link) return

      try {
        setSavingToGalleryFor((prev) => new Set(prev).add(characterId))

        // The one delete door: a photo that is still the portrait (or is in
        // use elsewhere) is listed in a confirmation before it goes.
        const outcome = await deleteStoredFileRequest(
          `/api/v1/characters/${characterId}/photos/${link.linkId}`,
          image.filename,
        )
        if (outcome === 'kept') return

        setCharacterGalleryLinks((prev) => prev.filter((l) => l.characterId !== characterId))
        showSuccessToast(`Removed from ${link.characterName}'s photo album`)
      } catch (error) {
        const errorMessage = getErrorMessage(error, 'Failed to remove from photo album')
        console.error('Remove from character gallery failed', { characterId, error: errorMessage })
        showErrorToast(errorMessage)
      } finally {
        setSavingToGalleryFor((prev) => {
          const newSet = new Set(prev)
          newSet.delete(characterId)
          return newSet
        })
      }
    },
    [characterGalleryLinks, image.filename]
  )

  const setAsAvatar = useCallback(
    async (entityType: EntityType, entityId: string) => {
      const key = `${entityType}-${entityId}-avatar`

      try {
        setSettingAvatar((prev) => new Set(prev).add(key))

        // All entities are now characters (personas migrated to characters with controlledBy: 'user')
        const endpoint = `/api/v1/characters/${entityId}?action=avatar`

        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // A stored file is named by its link id (refactor 4.17 Phase 5).
          body: JSON.stringify({ imageId: image.linkId ?? image.id }),
        })

        if (!response.ok) {
          const data = await response.json()
          throw new Error(errorSentence(data) ?? 'Failed to set avatar')
        }

        showSuccessToast('Set as avatar for character')
        onAvatarSet?.()
      } catch (error) {
        const errorMessage = getErrorMessage(error, 'Failed to set avatar')
        console.error('Set avatar failed', { entityType, entityId, error: errorMessage })
        showErrorToast(errorMessage)
      } finally {
        setSettingAvatar((prev) => {
          const newSet = new Set(prev)
          newSet.delete(key)
          return newSet
        })
      }
    },
    [image.id, image.linkId, onAvatarSet]
  )

  const handleDownload = useCallback(async () => {
    try {
      const filepath = image.url || image.filepath
      const src = filepath.startsWith('/') ? filepath : `/${filepath}`
      const response = await fetch(src)
      const blob = await response.blob()
      await triggerDownload(blob, image.filename)
    } catch (error) {
      const errorMessage = getErrorMessage(error)
      console.error('Failed to download image', { imageId: image.id, error: errorMessage })
    }
  }, [image.id, image.filename, image.url, image.filepath])

  const handleSaveToGallery = useCallback(async () => {
    setSavingToGallery(true)
    try {
      const response = await fetch('/api/v1/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Saved by its link (#260); an older `files.id` resolves too.
        body: JSON.stringify({ linkId: image.linkId ?? image.id }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(errorSentence(data) ?? 'Failed to save to gallery')
      }
      showSuccessToast('Saved to your gallery')
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to save to gallery')
      console.error('Save to gallery failed', { imageId: image.id, error: message })
      showErrorToast(message)
    } finally {
      setSavingToGallery(false)
    }
  }, [image.id, image.linkId])

  const handleCopyToClipboard = useCallback(async () => {
    try {
      const filepath = image.url || image.filepath
      const src = filepath.startsWith('/') ? filepath : `/${filepath}`
      await copyImageToClipboard(src)
      showSuccessToast('Image copied to clipboard')
    } catch (error) {
      const errorMessage = getErrorMessage(error)
      console.error('Failed to copy image to clipboard', { imageId: image.id, error: errorMessage })
      showErrorToast('Failed to copy image to clipboard')
    }
  }, [image.id, image.url, image.filepath])

  const canShare = share.canShareFile(image.filename, image.mimeType)
  const { shareFile } = share

  const handleShare = useCallback(
    async (source?: Element | null) => {
      const filepath = image.url || image.filepath
      const src = filepath.startsWith('/') ? filepath : `/${filepath}`
      await shareFile({ url: src, filename: image.filename, mimeType: image.mimeType }, source)
    },
    [shareFile, image.url, image.filepath, image.filename, image.mimeType]
  )

  return {
    characterGalleryLinks,
    savingToGalleryFor,
    settingAvatar,
    addToCharacterGallery,
    removeFromCharacterGallery,
    setAsAvatar,
    handleDownload,
    handleCopyToClipboard,
    canShare,
    handleShare,
    handleSaveToGallery,
    savingToGallery,
    updateCharacterGalleryLinks,
  }
}
