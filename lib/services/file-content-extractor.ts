/**
 * File Content Extractor Service
 *
 * Extracts text content from various file types for use in
 * project context and LLM tool calls.
 *
 * Supported formats:
 * - Text files (.txt, .md, .csv, etc.)
 * - Code files (.ts, .js, .py, .json, etc.)
 * - PDF files
 * - Images (returns description if available)
 *
 * @module services/file-content-extractor
 */

import { logger } from '@/lib/logger'
import { formatBytes } from '@/lib/utils/format-bytes'
import { convertPdfBufferToText } from '@/lib/mount-index/converters/pdf-converter'
import { getErrorMessage } from '@/lib/error-utils'
import { STORE_OUT_OF_SIGHT } from '@/lib/mount-index/capabilities'
import { whyOutOfSight } from '@/lib/mount-index/hidden-from-characters'
import { readStoredFileBytes } from '@/lib/files/stored-file-ref'
import { storedFileNameOf, storedMimeTypeOf, type StoredFileRecord } from '@/lib/files/stored-file-records'
import { storedFileCaption } from '@/lib/files/stored-file-caption'

/**
 * Result of content extraction
 */
export interface ExtractedContent {
  /** Whether extraction was successful */
  success: boolean
  /** The extracted text content */
  content?: string
  /** Content type hint for the LLM */
  contentType: 'text' | 'code' | 'markdown' | 'image_description' | 'binary' | 'error'
  /** Language hint for code files */
  language?: string
  /** Error message if extraction failed */
  error?: string
  /** Truncated flag if content was too large */
  truncated?: boolean
}

/** Maximum content length to return (chars) */
const MAX_CONTENT_LENGTH = 50000

/** Text-based MIME types that can be extracted directly */
const TEXT_MIME_TYPES = [
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'text/xml',
  'application/json',
  'application/xml',
]

/** Code file extensions and their language hints */
const CODE_EXTENSIONS: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.scala': 'scala',
  '.r': 'r',
  '.sql': 'sql',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.css': 'css',
  '.scss': 'scss',
  '.less': 'less',
  '.vue': 'vue',
  '.svelte': 'svelte',
}

/** Image MIME types */
const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]

/**
 * Check if MIME type is text-based
 */
function isTextMimeType(mimeType: string): boolean {
  return TEXT_MIME_TYPES.includes(mimeType) ||
    mimeType.startsWith('text/') ||
    mimeType.includes('json') ||
    mimeType.includes('xml')
}

/**
 * Check if MIME type is an image
 */
function isImageMimeType(mimeType: string): boolean {
  return IMAGE_MIME_TYPES.includes(mimeType) || mimeType.startsWith('image/')
}

/**
 * Get language hint from filename
 */
function getLanguageFromFilename(filename: string): string | undefined {
  const ext = filename.toLowerCase().match(/\.[^.]+$/)?.[0]
  return ext ? CODE_EXTENSIONS[ext] : undefined
}

/**
 * Extract content from a text file
 */
async function extractTextContent(
  buffer: Buffer,
  filename: string
): Promise<ExtractedContent> {
  try {
    let content = buffer.toString('utf-8')
    let truncated = false

    if (content.length > MAX_CONTENT_LENGTH) {
      content = content.slice(0, MAX_CONTENT_LENGTH)
      truncated = true
    }

    const language = getLanguageFromFilename(filename)
    const isMarkdown = filename.toLowerCase().endsWith('.md') ||
      filename.toLowerCase().endsWith('.markdown')

    return {
      success: true,
      content,
      contentType: language ? 'code' : isMarkdown ? 'markdown' : 'text',
      language,
      truncated,
    }
  } catch (error) {
    logger.error('Error extracting text content', {
      filename,
      error: getErrorMessage(error),
    })
    return {
      success: false,
      contentType: 'error',
      error: 'Failed to extract text content',
    }
  }
}

/**
 * Extract content from a PDF file
 *
 * Reads through `convertPdfBufferToText`, the one PDF text reader, which
 * answers '' on any failure; the regex fallback covers that case.
 */
async function extractPdfContent(buffer: Buffer): Promise<ExtractedContent> {
  try {
    let content = (await convertPdfBufferToText(buffer)).trim()

    if (!content) {
      logger.warn('PDF reader found no text, using native fallback extraction', {
        size: buffer.length,
      })
      content = extractPdfTextFallback(buffer)
    }

    if (!content) {
      return {
        success: false,
        contentType: 'error',
        error: 'Failed to extract PDF content (no text found)',
      }
    }

    logger.debug('Extracted PDF content', { size: buffer.length, chars: content.length })

    let truncated = false
    if (content.length > MAX_CONTENT_LENGTH) {
      content = content.slice(0, MAX_CONTENT_LENGTH)
      truncated = true
    }

    return {
      success: true,
      content,
      contentType: 'text',
      truncated,
    }
  } catch (error) {
    logger.error('Error extracting PDF content', {
      error: getErrorMessage(error),
    })
    return {
      success: false,
      contentType: 'error',
      error: 'Failed to extract PDF content',
    }
  }
}

function extractPdfTextFallback(buffer: Buffer): string {
  const raw = buffer.toString('latin1')

  const textChunks: string[] = []

  const literalMatches = raw.matchAll(/\(([^\)]{1,4000})\)\s*Tj/g)
  for (const match of literalMatches) {
    const decoded = decodePdfEscapes(match[1]).trim()
    if (decoded.length >= 2) {
      textChunks.push(decoded)
    }
  }

  const arrayMatches = raw.matchAll(/\[([\s\S]*?)\]\s*TJ/g)
  for (const match of arrayMatches) {
    const arrayChunk = match[1]
    const itemMatches = arrayChunk.matchAll(/\(([^\)]{1,4000})\)/g)
    const parts: string[] = []
    for (const item of itemMatches) {
      const decoded = decodePdfEscapes(item[1]).trim()
      if (decoded.length >= 1) {
        parts.push(decoded)
      }
    }
    if (parts.length > 0) {
      textChunks.push(parts.join(' '))
    }
  }

  const streamMatches = raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)
  for (const match of streamMatches) {
    const asciiRuns = (match[1].match(/[A-Za-z0-9][A-Za-z0-9\s,.;:!?()'"\-]{20,}/g) || [])
      .map(s => s.replace(/\s+/g, ' ').trim())
      .filter(s => s.length >= 20)
    textChunks.push(...asciiRuns)
  }

  const deduped = Array.from(new Set(textChunks))
  return deduped.join('\n').trim()
}

function decodePdfEscapes(input: string): string {
  return input
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\')
}

/**
 * Handle image file - return its caption if it has one
 */
function handleImageContent(name: string, caption: string | null, width: number | null, height: number | null): ExtractedContent {
  if (caption) {
    return {
      success: true,
      content: caption,
      contentType: 'image_description',
    }
  }

  return {
    success: true,
    content: `[Image: ${name}${width && height ? ` (${width}x${height})` : ''}]`,
    contentType: 'image_description',
  }
}

/**
 * Extract text content from a stored file: its link (name, type, size, bytes)
 * and its meta (an image's dimensions). An image answers its caption (the
 * link's description) rather than its bytes.
 *
 * @param file The stored file (link with content, and its meta or null)
 * @returns Extracted content result
 */
export async function extractFileContent(
  file: StoredFileRecord,
): Promise<ExtractedContent> {
  const log = logger.child({ module: 'file-content-extractor', linkId: file.linkId })
  const { link, meta } = file
  const name = storedFileNameOf(link)
  const mimeType = storedMimeTypeOf(link)
  const size = link.fileSizeBytes ?? 0
  log.debug('Extracting stored file content', { mimeType, size, hasMeta: !!meta })

  // Handle images - return description
  if (isImageMimeType(mimeType)) {
    // A model reads the caption. The read below asks the store's door by itself; this asks it here.
    const outOfSight = await whyOutOfSight(link.mountPointId)
    if (outOfSight) {
      log.info('The caption of a picture is not given out: its store is out of sight', { mountPointId: link.mountPointId, outOfSight })
      return { success: false, contentType: 'error', error: STORE_OUT_OF_SIGHT[outOfSight] }
    }
    const caption = storedFileCaption(link)
    return handleImageContent(name, caption, meta?.width ?? null, meta?.height ?? null)
  }

  // Check if file is too large
  if (size > 10 * 1024 * 1024) { // 10MB limit for extraction
    log.warn('File too large for extraction', { size })
    return {
      success: false,
      contentType: 'error',
      error: 'File too large for content extraction (max 10MB)',
    }
  }

  // Read the bytes from the store
  const stored = await readStoredFileBytes(link)
  if (!stored) {
    log.error('Failed to read stored file bytes', {
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
    })
    return {
      success: false,
      contentType: 'error',
      error: 'Failed to download file from storage',
    }
  }
  const buffer = stored.bytes

  // Handle PDF files
  if (mimeType === 'application/pdf') {

    return extractPdfContent(buffer)
  }

  // Handle text-based files
  if (isTextMimeType(mimeType)) {

    return extractTextContent(buffer, name)
  }

  // Handle code files by extension
  const language = getLanguageFromFilename(name)
  if (language) {

    return extractTextContent(buffer, name)
  }

  // Unknown binary format

  return {
    success: true,
    content: `[Binary file: ${name} (${mimeType}, ${formatBytes(size)})]`,
    contentType: 'binary',
  }
}
