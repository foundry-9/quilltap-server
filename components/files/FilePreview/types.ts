/**
 * Types for FilePreview components
 */

import { FileInfo } from '../types'
import { previewKindOf } from '@/lib/folder-browser/preview-kind'

export type PreviewType = 'image' | 'pdf' | 'text' | 'unsupported'

export interface FilePreviewRendererProps {
  /** The file to preview */
  file: FileInfo
  /** URL to fetch the file content */
  fileUrl: string
}

/**
 * Determine the preview type for a file based on its MIME type and isPlainText flag
 * (`previewKindOf`, narrowed to the viewers this modal has: Markdown reads as
 * text, and DOCX — which only the document-store viewer renders — as unsupported).
 * @param mimeType The file's MIME type
 * @param isPlainText Optional flag from text detection (if true, file is previewable as text)
 */
export function getPreviewType(mimeType: string, isPlainText?: boolean): PreviewType {
  const kind = previewKindOf({ mimeType, isPlainText })
  if (kind === 'markdown' || kind === 'diagram') return 'text'
  if (kind === 'docx') return 'unsupported'
  return kind
}
