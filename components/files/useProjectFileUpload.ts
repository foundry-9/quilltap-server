'use client'

/**
 * Hook for uploading files to a project
 * Supports multiple file selection and folder path specification
 *
 * Uploads go through the files collection's upload action
 * (`POST /api/v1/files?action=upload`, `projectId` in the form). The hook used
 * to post to `/api/v1/projects/[id]/files/upload`, a route that never existed
 * under v1, so every upload from the project page's Files card failed with
 * Next's 409 "Server Action unavailable".
 */

import { useRef, useState, useCallback } from 'react'
import { safeJsonParse } from '@/lib/fetch-helpers'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { errorSentence } from '@/lib/api/contract/errors'
import type { FileUploadedResponse } from '@/lib/api/contract/responses/files'
import { getErrorMessage } from '@/lib/error-utils'

export interface UploadedProjectFile {
  id: string
  originalFilename: string
  mimeType: string
  size: number
  category: string
  folderPath: string
  createdAt: string
}

interface UseProjectFileUploadOptions {
  projectId: string
  folderPath?: string
  onSuccess?: (files: UploadedProjectFile[]) => void
}

export function useProjectFileUpload({
  projectId,
  folderPath = '/',
  onSuccess,
}: UseProjectFileUploadOptions) {
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const fileArray = Array.from(files)
    if (fileArray.length === 0) return

    setUploading(true)
    setError(null)
    setUploadProgress({ current: 0, total: fileArray.length })

    const uploadedFiles: UploadedProjectFile[] = []
    const errors: string[] = []

    for (let i = 0; i < fileArray.length; i++) {
      const file = fileArray[i]
      setUploadProgress({ current: i + 1, total: fileArray.length })

      try {
        const formData = new FormData()
        formData.append('file', file)
        formData.append('projectId', projectId)
        if (folderPath && folderPath !== '/') {
          formData.append('folderPath', folderPath)
        }

        const res = await fetch('/api/v1/files?action=upload', {
          method: 'POST',
          body: formData,
        })

        const data = await safeJsonParse<Partial<FileUploadedResponse>>(res)

        if (!res.ok || !data.data) {
          throw new Error(errorSentence(data) ?? 'Failed to upload file')
        }

        uploadedFiles.push(data.data)
      } catch (err) {
        const errorMessage = getErrorMessage(err)
        console.error('[useProjectFileUpload] Failed to upload file', {
          filename: file.name,
          error: errorMessage,
        })
        errors.push(`${file.name}: ${errorMessage}`)
      }
    }

    setUploading(false)
    setUploadProgress(null)

    // Reset file input
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }

    // Show results
    if (uploadedFiles.length > 0) {
      const message = uploadedFiles.length === 1
        ? 'File uploaded'
        : `${uploadedFiles.length} files uploaded`
      showSuccessToast(message)
      onSuccess?.(uploadedFiles)
    }

    if (errors.length > 0) {
      setError(errors.join('\n'))
      if (errors.length === 1) {
        showErrorToast(errors[0])
      } else {
        showErrorToast(`${errors.length} files failed to upload`)
      }
    }
  }, [projectId, folderPath, onSuccess])

  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    await uploadFiles(files)
  }, [uploadFiles])

  const triggerFileSelect = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  return {
    uploading,
    error,
    uploadProgress,
    fileInputRef,
    uploadFiles,
    handleFileSelect,
    triggerFileSelect,
  }
}
