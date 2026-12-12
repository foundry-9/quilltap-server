'use client'

/**
 * useFileActions Hook
 *
 * Provides action handlers for file operations:
 * - Download
 * - Share
 * - Delete
 * - Future: Move, Rename, Associate with characters/projects
 */

import { useState, useCallback } from 'react'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'
import { triggerUrlDownload } from '@/lib/download-utils'
import { useShare } from '@/hooks/useShare'
import { FileInfo } from '../../types'
import { buildMountBlobUrl, buildMountFileItemUrl } from '../../mountBlobUrl'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

interface FileAssociation {
  characters: { id: string; name: string; usage: string }[]
  messages: { chatId: string; chatName: string; messageId: string }[]
}

interface UseFileActionsOptions {
  file: FileInfo
  onDelete?: (fileId: string) => void
  onMoveToProject?: (fileId: string) => void
  onClose?: () => void
}

interface UseFileActionsResult {
  /** Download the file */
  handleDownload: () => Promise<void>
  /** Whether the file can go to the share sheet here; hide the control when false */
  canShare: boolean
  /** Share the file; `source` is the pressed control */
  handleShare: (source?: Element | null) => Promise<void>
  /** Delete the file (with confirmation) */
  handleDelete: () => Promise<void>
  /** Move file (opens modal) */
  handleMoveToProject: () => void
  /** Whether delete is in progress */
  isDeleting: boolean
  /** Whether the file can be moved (always true - can move to project, between projects, or to general) */
  canMoveToProject: boolean
  /** Pending delete info when file has associations */
  pendingDelete: {
    fileId: string
    associations: FileAssociation
  } | null
  /** Confirm deletion with dissociation */
  confirmDelete: () => Promise<void>
  /** Cancel pending delete */
  cancelDelete: () => void
}

export function useFileActions({
  file,
  onDelete,
  onMoveToProject,
  onClose,
}: UseFileActionsOptions): UseFileActionsResult {
  const [isDeleting, setIsDeleting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<{
    fileId: string
    associations: FileAssociation
  } | null>(null)

  // Files can always be moved - to a project, between projects, or back to general files
  const canMoveToProject = true

  const isMountBlob = !!file.mountPointId && !!file.relativePath
  const share = useShare()

  /** Where the file's bytes are served from, and the name they go by. */
  const bytesOf = useCallback(() => {
    const filename = file.originalFilename || file.filename || 'download'
    const url = isMountBlob && file.mountPointId && file.relativePath
      ? buildMountBlobUrl(file.mountPointId, file.relativePath)
      : `/api/v1/files/${file.id}`
    return { url, filename }
  }, [file, isMountBlob])

  const canShare = share.canShareFile(file.originalFilename || file.filename || 'download', file.mimeType)
  const { shareFile } = share

  const handleShare = useCallback(
    async (source?: Element | null) => {
      await shareFile({ ...bytesOf(), mimeType: file.mimeType }, source)
    },
    [shareFile, bytesOf, file.mimeType]
  )

  const handleDownload = useCallback(async () => {
    try {
      const { url, filename } = bytesOf()
      await triggerUrlDownload(url, filename)
      showSuccessToast('Download started')
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to download file')
      console.error('[useFileActions] Download failed', { fileId: file.id, error: message })
      showErrorToast(message)
    }
  }, [file.id, bytesOf])

  const handleDelete = useCallback(async () => {
    const confirmed = await showConfirmation({
      body: 'Send this file to the incinerator? This cannot be undone.',
      confirmLabel: 'Delete file',
      tone: 'danger',
    })
    if (!confirmed) {
      return
    }

    setIsDeleting(true)

    try {
      const deleteUrl = isMountBlob && file.mountPointId && file.relativePath
        ? buildMountFileItemUrl(file.mountPointId, file.relativePath)
        : `/api/v1/files/${file.id}`
      const response = await fetch(deleteUrl, {
        method: 'DELETE',
      })

      const data = await response.json().catch(() => ({}))

      if (response.ok) {
        showSuccessToast('File deleted')
        onDelete?.(file.id)
        onClose?.()
      } else if (!isMountBlob && data.details?.code === 'FILE_HAS_ASSOCIATIONS') {
        // File has associations - show confirmation dialog. Mount-blob deletes
        // have no association check (the legacy files table isn't involved).
        setPendingDelete({
          fileId: file.id,
          associations: data.details.associations,
        })
      } else {
        throw new Error(errorSentence(data) ?? 'Failed to delete file')
      }
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to delete file')
      console.error('[useFileActions] Delete failed', {
        fileId: file.id,
        error: message,
      })
      showErrorToast(message)
    } finally {
      setIsDeleting(false)
    }
  }, [file, isMountBlob, onDelete, onClose])

  const handleMoveToProject = useCallback(() => {
    onMoveToProject?.(file.id)
  }, [file, onMoveToProject])

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return

    setIsDeleting(true)

    try {
      const response = await fetch(`/api/v1/files/${pendingDelete.fileId}?dissociate=true`, {
        method: 'DELETE',
      })

      if (response.ok) {
        showSuccessToast('File deleted')
        setPendingDelete(null)
        onDelete?.(pendingDelete.fileId)
        onClose?.()
      } else {
        const data = await response.json().catch(() => ({}))
        throw new Error(errorSentence(data) ?? 'Failed to delete file')
      }
    } catch (error) {
      const message = getErrorMessage(error, 'Failed to delete file')
      console.error('[useFileActions] Delete with dissociation failed', {
        fileId: pendingDelete.fileId,
        error: message,
      })
      showErrorToast(message)
    } finally {
      setIsDeleting(false)
    }
  }, [pendingDelete, onDelete, onClose])

  const cancelDelete = useCallback(() => {
    setPendingDelete(null)
  }, [])

  return {
    handleDownload,
    canShare,
    handleShare,
    handleDelete,
    handleMoveToProject,
    isDeleting,
    canMoveToProject,
    pendingDelete,
    confirmDelete,
    cancelDelete,
  }
}
