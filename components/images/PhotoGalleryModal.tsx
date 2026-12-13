'use client'

/**
 * PhotoGalleryModal — the **chat gallery**: every image in one
 * conversation, whatever produced it — the backdrops the Lantern painted, the
 * portraits Aurora repainted, the cast's own standing portraits, pictures a
 * character summoned, photographs the reader attached, pictures brought out of
 * an album, and pictures woven into the prose. That listing comes from the
 * single server-side enumerator (`lib/photos/chat-gallery.ts`) through
 * `useChatGallery`, which is the same query the sidebar's `Gallery (N)` reads —
 * so the count and the grid are one answer and cannot disagree.
 *
 * The grid is a `BaseModal` (which portals to `document.body`); the detail
 * lightboxes it opens are portaled later, so they paint above it.
 */

import { useState, useEffect, useCallback, useMemo } from 'react'
import { Icon } from '@/components/ui/icon'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'
import { useImageNavigation } from '@/hooks/useImageNavigation'
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { downloadGalleryEntry } from '@/lib/download-utils'
import { useChatGallery } from '@/components/chat/hooks/useChatGallery'
import type { ChatGalleryEntry, ChatGallerySource } from '@/lib/photos/chat-gallery'
import ChatGalleryImageViewModal from '@/components/chat/ChatGalleryImageViewModal'
import { SaveImageDialog } from '@/components/chat/SaveImageDialog'
import DeletedImagePlaceholder from './DeletedImagePlaceholder'
import { UncensoredBadge } from './UncensoredBadge'
import { getErrorMessage } from '@/lib/error-utils'
import { deleteStoredFileRequest, onlyInChat } from '@/components/library/stored-file-delete'

type PhotoGalleryModalProps = {
  isOpen: boolean
  onClose: () => void
  /** The chat gallery is the only subject left; a character's album is a Library view (refactor 4.17 Phase 9). */
  mode: 'chat'
  chatId: string
  onImageDeleted?: (fileId: string) => void
  /** Scroll the transcript to a message, from the detail view's Jump link. */
  onJumpToMessage?: (messageId: string) => void
}

const THUMBNAIL_SIZES = [80, 100, 120, 150, 180, 200]
const DEFAULT_THUMBNAIL_INDEX = 2 // 120px

/** Chip labels, in the order the chips are shown. */
const SOURCE_LABELS: Record<ChatGallerySource, string> = {
  'story-background': 'Backgrounds',
  avatar: 'Avatars',
  portrait: 'Portraits',
  generated: 'Generated',
  attachment: 'Attached',
  kept: 'Kept',
  inline: 'Inline',
}

const SOURCE_ORDER: readonly ChatGallerySource[] = [
  'story-background',
  'avatar',
  'portrait',
  'generated',
  'attachment',
  'kept',
  'inline',
]

/** `'all'` is the resting state; a chip narrows to one source. */
type SourceFilter = ChatGallerySource | 'all'

export default function PhotoGalleryModal(props: PhotoGalleryModalProps) {
  const { isOpen, onClose, chatId, onImageDeleted } = props

  const [thumbnailSizeIndex, setThumbnailSizeIndex] = useState(DEFAULT_THUMBNAIL_INDEX)
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [missingImages, setMissingImages] = useState<Set<string>>(new Set())
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [saveTargetId, setSaveTargetId] = useState<string | null>(null)

  // The chat gallery rides its own query — shared with the sidebar count, and
  // refreshed by the `chats` realtime topic when a background job lands a new
  // backdrop or avatar.
  const {
    entries: galleryEntries,
    counts: galleryCounts,
    total: galleryTotal,
    isLoading: galleryLoading,
    invalidate: invalidateGallery,
  } = useChatGallery(chatId, { enabled: isOpen })

  const thumbnailSize = THUMBNAIL_SIZES[thumbnailSizeIndex]

  const entries = useMemo(
    () =>
      sourceFilter === 'all'
        ? galleryEntries
        : galleryEntries.filter((e) => e.source === sourceFilter),
    [galleryEntries, sourceFilter],
  )

  const itemCount = entries.length
  const selectedEntry = selectedIndex >= 0 ? entries[selectedIndex] : null
  const saveTarget = saveTargetId
    ? galleryEntries.find((e) => e.id === saveTargetId) ?? null
    : null

  const title = 'Chat Photos'

  const emptyStateText =
    sourceFilter === 'all'
      ? 'No photos in this chat'
      : `No ${SOURCE_LABELS[sourceFilter].toLowerCase()} in this chat`

  // Reset transient state when the modal closes.
  useEffect(() => {
    if (!isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- modal reset on close; parent renders unconditionally
      setSelectedIndex(-1)
      setSourceFilter('all')
      setSaveTargetId(null)
    }
  }, [isOpen])

  // Body-scroll lock while the grid is up. Escape is the shell's (below).
  useImageNavigation({
    isOpen,
    onClose,
    handleEscape: false,
  })

  // A detail lightbox (`FullScreenImageViewer` does not take focus) or the
  // save dialog is up: Escape belongs to it, not to the grid underneath.
  const childOpen = selectedIndex !== -1 || saveTargetId !== null

  const handleZoomIn = () => {
    if (thumbnailSizeIndex < THUMBNAIL_SIZES.length - 1) {
      setThumbnailSizeIndex((prev) => prev + 1)
    }
  }

  const handleZoomOut = () => {
    if (thumbnailSizeIndex > 0) {
      setThumbnailSizeIndex((prev) => prev - 1)
    }
  }

  const handlePrev = () => {
    setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev))
  }

  const handleNext = () => {
    setSelectedIndex((prev) => (prev < itemCount - 1 ? prev + 1 : prev))
  }

  const handleDownload = useCallback(async (entry: ChatGalleryEntry) => {
    try {
      await downloadGalleryEntry(entry)
    } catch (error) {
      console.error('Failed to download image:', { error: getErrorMessage(error) })
      showErrorToast('Failed to download image')
    }
  }, [])

  const handleDeleteEntry = useCallback(
    async (entry: ChatGalleryEntry) => {
      // The bin is only offered where the chat owns the record; an entry
      // arriving here without it would be a bug, not a user action. The entry's
      // id is its stored file's link id, which `/chat-files/[id]` takes.
      if (!entry.deletable) return
      const confirmed = await showConfirmation({
        body: 'Permanently delete this photo? This cannot be undone.',
        confirmLabel: 'Delete photo',
        tone: 'danger',
      })
      if (!confirmed) return

      try {
        // The one delete door: a picture attached in this chat is taken off
        // its messages without a second question; one used elsewhere too (a
        // portrait, another chat) is listed first.
        const outcome = await deleteStoredFileRequest(`/api/v1/chat-files/${entry.id}`, entry.filename, {
          expectedUses: onlyInChat(chatId),
        })
        if (outcome === 'kept') return

        showSuccessToast('Image deleted')
        setSelectedIndex(-1)
        invalidateGallery()
        onImageDeleted?.(entry.id)
      } catch (error) {
        console.error('Failed to delete image:', { error: getErrorMessage(error) })
        showErrorToast(getErrorMessage(error, 'Failed to delete image'))
      }
    },
    [invalidateGallery, onImageDeleted, chatId],
  )

  const handleCloseDetail = () => {
    setSelectedIndex(-1)
  }

  if (!isOpen) return null

  const maxColumns = Math.floor(800 / (thumbnailSize + 8)) || 1
  const visibleColumns = Math.min(itemCount || 1, maxColumns)
  const containerWidth = visibleColumns * (thumbnailSize + 8)
  const loading = galleryLoading

  const renderFilterChips = () => {
    const chips = SOURCE_ORDER.filter((source) => (galleryCounts[source] ?? 0) > 0)
    // One kind of picture is not a filter — it is the whole gallery.
    if (chips.length < 2) return null

    return (
      <div
        className="qt-tab-group px-4 pt-3"
        role="group"
        aria-label="Filter by where the picture came from"
      >
        <button
          type="button"
          onClick={() => setSourceFilter('all')}
          aria-pressed={sourceFilter === 'all'}
          className={'qt-tab' + (sourceFilter === 'all' ? ' qt-tab-active' : '')}
        >
          All ({galleryTotal})
        </button>
        {chips.map((source) => (
          <button
            key={source}
            type="button"
            onClick={() => setSourceFilter(source)}
            aria-pressed={sourceFilter === source}
            className={'qt-tab' + (sourceFilter === source ? ' qt-tab-active' : '')}
          >
            {SOURCE_LABELS[source]} ({galleryCounts[source]})
          </button>
        ))}
      </div>
    )
  }

  const renderChatEntry = (entry: ChatGalleryEntry, index: number) => {
    const isMissing = missingImages.has(entry.id)

    if (isMissing) {
      return (
        <div
          key={entry.id}
          className="relative rounded overflow-hidden"
          style={{ width: thumbnailSize, height: thumbnailSize }}
        >
          <DeletedImagePlaceholder
            imageId={entry.id}
            filename={entry.filename}
            onCleanup={invalidateGallery}
            className="w-full h-full absolute inset-0 !p-2"
          />
        </div>
      )
    }

    return (
      <div
        key={entry.id}
        className="relative group rounded overflow-hidden"
        style={{ width: thumbnailSize, height: thumbnailSize }}
      >
        <button
          type="button"
          onClick={() => setSelectedIndex(index)}
          className="relative w-full h-full overflow-hidden rounded hover:ring-2 hover:ring-ring focus:ring-2 qt-focus-ring focus:outline-none transition-all"
          title={entry.filename}
        >
          <img
            src={entry.url}
            alt={entry.filename}
            className="w-full h-full object-cover"
            onError={() => setMissingImages((prev) => new Set(prev).add(entry.id))}
          />
          {(entry.isCurrent || entry.generationModeration) && (
            <span className="absolute top-1 left-1 flex flex-col items-start gap-1">
              {entry.isCurrent && (
                <span className="qt-bg-success qt-text-on-success text-xs px-1.5 py-0.5 rounded font-medium">
                  current
                </span>
              )}
              <UncensoredBadge moderation={entry.generationModeration} />
            </span>
          )}
        </button>

        {/* Hover actions — the same shape and the same qt-* classes the
            character gallery's thumbnails use. */}
        <div className="absolute bottom-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              setSaveTargetId(entry.id)
            }}
            className="p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary hover:qt-bg-primary hover:qt-text-on-primary transition-colors"
            title="Save to a photo album"
            aria-label="Save to a photo album"
          >
            <Icon name="bookmark" className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              void handleDownload(entry)
            }}
            className="p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary hover:qt-bg-primary hover:qt-text-on-primary transition-colors"
            title="Download image"
            aria-label="Download image"
          >
            <Icon name="download" className="w-4 h-4" />
          </button>
          {entry.deletable && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void handleDeleteEntry(entry)
              }}
              className="p-1.5 rounded-full qt-shadow-md qt-bg-card qt-text-secondary hover:qt-bg-destructive hover:qt-text-on-destructive transition-colors"
              title="Delete image"
              aria-label="Delete image"
            >
              <Icon name="trash" className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    )
  }

  const renderItems = () => {
    if (loading) {
      return (
        <div className="qt-loading-state py-12">
          <p className="qt-text-secondary">Loading images...</p>
        </div>
      )
    }

    if (itemCount === 0) {
      return (
        <div className="qt-loading-state py-12">
          <p className="qt-text-secondary">{emptyStateText}</p>
        </div>
      )
    }

    return (
      <div className="flex flex-wrap gap-2 justify-center" style={{ maxWidth: `${containerWidth}px` }}>
        {entries.map(renderChatEntry)}
      </div>
    )
  }

  return (
    <>
      <BaseModal
        isOpen={isOpen}
        onClose={onClose}
        headerless
        maxWidth="full"
        className="!max-w-[90cqw] min-w-[300px]"
        bodyClassName="flex flex-col flex-1 min-h-0"
        closeOnEscape={!childOpen}
      >
        <div className="qt-dialog-header border-b qt-border-default">
          <ModalTitle className="qt-heading-4 qt-text">{title}</ModalTitle>
          <div className="flex items-center gap-2">
            <button
              onClick={handleZoomOut}
              disabled={thumbnailSizeIndex === 0}
              className="p-2 qt-text-secondary hover:qt-text disabled:opacity-30 disabled:cursor-not-allowed"
              title="Smaller thumbnails"
              aria-label="Smaller thumbnails"
            >
              <Icon name="zoom-out" className="w-5 h-5" />
            </button>
            <button
              onClick={handleZoomIn}
              disabled={thumbnailSizeIndex === THUMBNAIL_SIZES.length - 1}
              className="p-2 qt-text-secondary hover:qt-text disabled:opacity-30 disabled:cursor-not-allowed"
              title="Larger thumbnails"
              aria-label="Larger thumbnails"
            >
              <Icon name="zoom-in" className="w-5 h-5" />
            </button>
            <button
              onClick={onClose}
              className="p-2 qt-text-secondary hover:qt-text"
              title="Close"
              aria-label="Close"
            >
              <Icon name="close" className="w-5 h-5" />
            </button>
          </div>
        </div>

        {renderFilterChips()}

        <div className="flex-1 overflow-y-auto p-4">{renderItems()}</div>
      </BaseModal>

      {selectedEntry && (
        <ChatGalleryImageViewModal
          isOpen={true}
          onClose={handleCloseDetail}
          entry={selectedEntry}
          onPrev={selectedIndex > 0 ? handlePrev : undefined}
          onNext={selectedIndex < itemCount - 1 ? handleNext : undefined}
          onDelete={() => handleDeleteEntry(selectedEntry)}
          onSave={() => setSaveTargetId(selectedEntry.id)}
          onJumpToMessage={
            props.onJumpToMessage
              ? (messageId) => {
                  props.onJumpToMessage?.(messageId)
                  handleCloseDetail()
                  onClose()
                }
              : undefined
          }
        />
      )}

      {saveTarget && (
        <SaveImageDialog
          isOpen={true}
          onClose={() => setSaveTargetId(null)}
          target={{ kind: 'chat', chatId: props.chatId, fileId: saveTarget.id }}
          attachments={[
            {
              id: saveTarget.id,
              filename: saveTarget.filename,
              filepath: saveTarget.url,
              mimeType: saveTarget.mimeType,
            },
          ]}
          onSaved={(info) => {
            showSuccessToast(`Saved to ${info.mountPoint}`)
            invalidateGallery()
          }}
        />
      )}
    </>
  )
}
