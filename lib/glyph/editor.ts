/**
 * The framework-free half of the glyph editor (`components/ui/glyph-editor.tsx`),
 * shared with its Angular port (`web/src/app/ui/glyph-editor.ts`): the value
 * it edits, the reading of the server's refusal, and the small helpers of the
 * SVG box.
 *
 * @module lib/glyph/editor
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { errorSentence } from '@/lib/api/contract/errors'

export interface GlyphEditorValue {
  emoji: string
  svg: string
}

/**
 * The server's refusal of a glyph SVG (a 400 with `INVALID_SVG` in
 * `details.code`), as the sentence to show under the box; null for any other
 * error. Reads both an item family's request error (which carries `code`) and
 * a plain `apiFetch` failure.
 */
export function glyphSvgRefusal(error: unknown): string | null {
  if (error instanceof ApiFetchError) {
    const info = error.info as { details?: { code?: unknown } } | undefined
    return info?.details?.code === 'INVALID_SVG' ? errorSentence(error.info) ?? 'That SVG would not do.' : null
  }
  if (error instanceof Error && (error as Error & { code?: unknown }).code === 'INVALID_SVG') return error.message
  return null
}

/** True when the box holds something worth previewing (the server decides the rest). */
export function looksLikeSvg(svg: string): boolean {
  return /^<svg[\s>/]/i.test(svg.trim())
}

/** A chosen file's text, read in the browser; nothing is uploaded. */
export function readAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsText(file)
  })
}

export const KB = (bytes: number) => (bytes / 1024).toFixed(1)
