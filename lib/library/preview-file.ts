/**
 * A stored file as the preview components take it, and what they say of it:
 * its icon, its type's label, its date, and the request that shares it. One
 * copy for both UIs.
 *
 * @module lib/library/preview-file
 */

import { buildMountFileRawUrl } from '@/lib/files/mount-file-url'
import { mimeTypeForName } from '@/lib/folder-browser/preview-kind'
import type { DocMountBrowserEntry } from '@/lib/schemas/mount-index.types'

export interface FileInfo {
  id: string
  originalFilename: string
  filename?: string
  mimeType: string
  size: number
  category: string
  folderPath?: string
  description?: string | null
  filepath?: string
  projectId?: string | null
  linkedTo?: string[]
  isPlainText?: boolean
  createdAt: string
  updatedAt: string
  /**
   * When present, the file lives in a database-backed Scriptorium mount point
   * (not the legacy files table). Thumbnail, preview, and delete calls route
   * through /api/v1/mount-points/{mountPointId}/blobs/{relativePath} instead
   * of /api/v1/files/{id}.
   */
  mountPointId?: string
  relativePath?: string
}

/**
 * Format date for display
 */
export function formatFileDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString()
}

/**
 * Get short file type label from MIME type
 */
export function getFileTypeLabel(mimeType: string): string {
  if (mimeType.startsWith('image/')) return 'Image'
  if (mimeType.startsWith('video/')) return 'Video'
  if (mimeType.startsWith('audio/')) return 'Audio'
  if (mimeType === 'application/pdf') return 'PDF'
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel')) return 'Spreadsheet'
  if (mimeType.includes('document') || mimeType.includes('word')) return 'Document'
  if (mimeType.includes('json')) return 'JSON'
  if (mimeType.includes('javascript')) return 'JavaScript'
  if (mimeType.includes('typescript')) return 'TypeScript'
  if (mimeType.startsWith('text/')) return 'Text'
  return 'File'
}

/**
 * Get file type icon based on MIME type
 */
export function getFileIcon(mimeType: string): string {
  if (mimeType.startsWith('image/')) return '\u{1F5BC}\uFE0F' // framed picture
  if (mimeType.startsWith('video/')) return '\u{1F3AC}' // clapper board
  if (mimeType.startsWith('audio/')) return '\u{1F3B5}' // musical note
  if (mimeType === 'application/pdf') return '\u{1F4C4}' // page facing up
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel')) return '\u{1F4CA}' // bar chart
  if (mimeType.includes('document') || mimeType.includes('word')) return '\u{1F4DD}' // memo
  if (mimeType.includes('json') || mimeType.includes('javascript') || mimeType.includes('typescript')) return '\u{1F4DC}' // scroll
  if (mimeType.startsWith('text/')) return '\u{1F4C3}' // page with curl
  return '\u{1F4C1}' // file folder
}

/**
 * Check if MIME type supports thumbnail generation
 */
export function supportsThumbnail(mimeType: string): boolean {
  const supportedTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
  ]
  return supportedTypes.includes(mimeType.toLowerCase())
}

export type ViewableEntry = Pick<
  DocMountBrowserEntry,
  'id' | 'mountPointId' | 'relativePath' | 'fileName' | 'fileType' | 'fileSizeBytes' | 'originalMimeType' | 'description' | 'createdAt' | 'updatedAt'
>

/** The shared preview components' file shape, for a store row. */
export function fileInfoOf(entry: ViewableEntry): FileInfo {
  return {
    id: entry.id,
    originalFilename: entry.fileName,
    filename: entry.fileName,
    mimeType: entry.originalMimeType || mimeTypeForName(entry.fileName),
    size: entry.fileSizeBytes,
    category: 'DOCUMENT',
    description: entry.description || null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    mountPointId: entry.mountPointId,
    relativePath: entry.relativePath,
  }
}

/** What sharing a store file takes: the bytes Download fetches, under the file's own name. */
export type ShareableEntry = Pick<ViewableEntry, 'mountPointId' | 'relativePath' | 'fileName' | 'originalMimeType'>

/** The `useShare().shareFile` request for a store file. */
export function documentShareRequest(entry: ShareableEntry) {
  return {
    url: buildMountFileRawUrl(entry.mountPointId, entry.relativePath),
    filename: entry.fileName,
    mimeType: entry.originalMimeType || mimeTypeForName(entry.fileName),
  }
}
