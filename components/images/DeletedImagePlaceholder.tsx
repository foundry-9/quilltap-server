'use client'

import { showConfirmation } from '@/lib/alert'
import { showErrorToast } from '@/lib/toast'
import { Icon } from '@/components/ui/icon'
import { getErrorMessage } from '@/lib/error-utils'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { deleteStoredFileRequest } from '@/components/library/stored-file-delete'

interface DeletedImagePlaceholderProps {
  imageId: string
  filename: string
  onCleanup?: () => void
  /**
   * Remove the dangling reference some other way than the generic
   * `DELETE /api/v1/images/{id}` — a picture that belongs to a record (a
   * wardrobe item's history) is removed through that record's own route, so
   * its links and pointers go with it. Throw to report failure.
   */
  onRemove?: () => Promise<void>
  width?: number
  height?: number
  className?: string
}

export default function DeletedImagePlaceholder({
  imageId,
  filename,
  onCleanup,
  onRemove,
  width = 400,
  height = 300,
  className = '',
}: DeletedImagePlaceholderProps) {
  const handleCleanup = async () => {
    const confirmed = await showConfirmation({
      body: 'This image file has been deleted. Remove this reference from the database? It cannot be undone.',
      confirmLabel: 'Remove reference',
      tone: 'danger',
    })
    if (!confirmed) return

    try {
      if (onRemove) {
        await onRemove()
      } else {
        // The one delete door. The confirmation above already asked to
        // clear the references, so what still uses the picture is let go of
        // (`dissociate`) without a second question.
        await deleteStoredFileRequest(`/api/v1/images/${imageId}`, filename, { expectedUses: () => true })
      }

      onCleanup?.()
    } catch (error) {
      showErrorToast(apiErrorMessage(error, getErrorMessage(error, 'Failed to remove image reference')))
    }
  }

  // Only apply width/height if not using a fill class
  const shouldApplyDimensions = !className.includes('w-full') && !className.includes('h-full')
  const style = shouldApplyDimensions ? { width, height } : undefined

  // Detect if we're in a compact/thumbnail mode (smaller padding)
  const isCompact = className.includes('!p-2')

  return (
    <div
      className={`flex flex-col items-center justify-center qt-bg-muted border-2 border-dashed border-muted-foreground rounded-lg ${isCompact ? 'p-1' : 'p-6'} ${className}`}
      style={style}
    >
      <Icon name="image" className={`qt-text-secondary ${isCompact ? 'w-6 h-6 mb-1' : 'w-12 h-12 mb-2'}`} />
      <p className={`qt-text font-medium text-center ${isCompact ? 'text-[10px] mb-0.5' : 'text-sm mb-2'}`}>
        Image Deleted
      </p>
      {!isCompact && (
        <p className="qt-text-xs text-center mb-4 break-words max-w-full">{filename}</p>
      )}
      <button
        onClick={handleCleanup}
        className={`qt-bg-destructive hover:qt-bg-destructive/90 qt-text-on-destructive rounded transition-colors ${isCompact ? 'px-1.5 py-0.5 text-[9px]' : 'px-3 py-1 text-xs'}`}
      >
        Remove
      </button>
    </div>
  )
}
