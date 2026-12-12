'use client'

import { useEffect, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { windowLayerProps } from '@/components/ui/dialog-routing'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'
import { downloadImageUrl } from '@/lib/download-utils'
import { copyImageToClipboard } from '@/lib/clipboard-utils'
import { useShare } from '@/hooks/useShare'
import { Icon } from '@/components/ui/icon'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'
import { deleteStoredFileRequest, onlyInChat } from '@/components/library/stored-file-delete'

interface ImageModalProps {
  isOpen: boolean
  onClose: () => void
  src: string
  filename: string
  // Optional props for gallery/deletion functionality
  fileId?: string
  /** The chat the picture is shown in: its own delete takes it off that chat's messages without a second question. */
  chatId?: string
  characterId?: string
  characterName?: string
  userCharacterId?: string
  userCharacterName?: string
  onDelete?: () => void
}

export default function ImageModal({
  isOpen,
  onClose,
  src,
  filename,
  fileId,
  chatId,
  characterId,
  characterName,
  userCharacterId,
  userCharacterName,
  onDelete,
}: ImageModalProps) {
  const [isTagging, setIsTagging] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const share = useShare()

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose()
    }
  }, [onClose])

  useEffect(() => {
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown)
      document.body.style.overflow = 'hidden'
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = ''
    }
  }, [isOpen, handleKeyDown])

  const handleDownload = async () => {
    try {
      // The URL, not the bytes: `?download=1` makes the route answer with an
      // `attachment` disposition, so the Electron shell streams a 4K backdrop
      // to disk through `will-download` rather than through renderer memory.
      await downloadImageUrl(src, filename)
    } catch (error) {
      console.error('Failed to download image:', { error: getErrorMessage(error) })
    }
  }

  const handleCopyToClipboard = async () => {
    try {
      await copyImageToClipboard(src)
      showSuccessToast('Image copied to clipboard')
    } catch (error) {
      console.error('Failed to copy image to clipboard:', error)
      showErrorToast('Failed to copy image to clipboard')
    }
  }

  /** Keep this chat file in one character's photo album (the AI's or the user's). */
  const saveToAlbum = async (targetId: string | undefined, albumOwner: string, logLabel: string) => {
    if (!fileId || !targetId) return

    setIsTagging(true)
    try {
      const res = await fetch(`/api/v1/characters/${targetId}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // A chat file's id is its stored file's link id.
        body: JSON.stringify({ linkId: fileId }),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(errorSentence(data) ?? 'Failed to save to photo album')
      }

      showSuccessToast(`Saved to ${albumOwner}'s photo album`)
    } catch (error) {
      console.error(`Failed to save to ${logLabel}:`, { error: getErrorMessage(error) })
      showErrorToast(getErrorMessage(error, 'Failed to save to photo album'))
    } finally {
      setIsTagging(false)
    }
  }

  const handleSaveToCharacterGallery = () =>
    saveToAlbum(characterId, characterName || 'character', 'character gallery')

  const handleSaveToUserCharacterGallery = () =>
    saveToAlbum(userCharacterId, userCharacterName || 'your character', 'user character gallery')

  const handleDelete = async () => {
    if (!fileId) return

    const confirmed = await showConfirmation({
      body: 'Permanently delete this photo? This cannot be undone.',
      confirmLabel: 'Delete photo',
      tone: 'danger',
    })
    if (!confirmed) return

    setIsDeleting(true)
    try {
      // The one delete door: a use outside this chat (a portrait, another
      // chat's message) is listed in a second question first.
      const outcome = await deleteStoredFileRequest(`/api/v1/chat-files/${fileId}`, filename, {
        expectedUses: onlyInChat(chatId),
      })
      if (outcome === 'kept') return

      showSuccessToast('Image deleted')
      onDelete?.()
      onClose()
    } catch (error) {
      console.error('Failed to delete image:', { error: getErrorMessage(error) })
      showErrorToast(getErrorMessage(error, 'Failed to delete image'))
    } finally {
      setIsDeleting(false)
    }
  }

  if (!isOpen) return null

  const canSaveToGallery = fileId && (characterId || userCharacterId)
  const canDelete = fileId

  // Use portal to render at document body level, avoiding stacking context issues
  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center qt-bg-overlay backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      {...windowLayerProps}
    >
      {/* Control buttons - top right */}
      <div className="absolute top-4 right-4 flex gap-2 z-10">
        {/* Save to character photo album */}
        {canSaveToGallery && characterId && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleSaveToCharacterGallery()
            }}
            disabled={isTagging}
            className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors disabled:opacity-50"
            title={`Save to ${characterName || 'character'}'s photo album`}
          >
            <Icon name="user" className="w-6 h-6" />
          </button>
        )}
        {/* Save to user character photo album */}
        {canSaveToGallery && userCharacterId && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleSaveToUserCharacterGallery()
            }}
            disabled={isTagging}
            className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors disabled:opacity-50"
            title={`Save to ${userCharacterName || 'your character'}'s photo album`}
          >
            <Icon name="user" className="w-6 h-6" />
          </button>
        )}
        {/* Download button */}
        <button
          onClick={(e) => {
            e.stopPropagation()
            handleDownload()
          }}
          className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors"
          title="Download"
        >
          <Icon name="download" className="w-6 h-6" />
        </button>
        {/* Copy to clipboard button */}
        <button
          onClick={(e) => {
            e.stopPropagation()
            handleCopyToClipboard()
          }}
          className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors"
          title="Copy to clipboard"
        >
          <Icon name="copy" className="w-6 h-6" />
        </button>
        {/* Share button — only where the shell or the browser can share */}
        {share.canShareFile(filename) && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              void share.shareFile({ url: src, filename }, e.currentTarget)
            }}
            className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors"
            title="Share…"
            aria-label="Share"
          >
            <Icon name="share" className="w-6 h-6" />
          </button>
        )}
        {/* Close button */}
        <button
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          className="p-2 qt-bg-overlay-btn hover:qt-bg-overlay-btn rounded-full qt-text-overlay transition-colors"
          title="Close"
        >
          <Icon name="close" className="w-6 h-6" />
        </button>
      </div>

      {/* Delete button - bottom right */}
      {canDelete && (
        <div className="absolute bottom-4 right-4 z-10">
          <button
            onClick={(e) => {
              e.stopPropagation()
              handleDelete()
            }}
            disabled={isDeleting}
            className="p-2 qt-bg-destructive/80 hover:qt-bg-destructive rounded-full qt-text-overlay transition-colors disabled:opacity-50"
            title="Delete image"
          >
            <Icon name="trash" className="w-6 h-6" />
          </button>
        </div>
      )}

      {/* Image container */}
      <div
        className="relative max-w-[90vw] max-h-[90vh] flex items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Using regular img instead of Next.js Image because authenticated API routes
            require session cookies, which Next.js image optimization doesn't forward */}
        { }
        <img
          src={src}
          alt={filename}
          className="max-w-full max-h-[90vh] w-auto h-auto object-contain"
        />
      </div>

      {/* Filename at bottom */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 qt-text-overlay-muted text-sm qt-bg-overlay-caption px-3 py-1 rounded">
        {filename}
      </div>
    </div>,
    document.body
  )
}
