/**
 * What the person is told of a source file that was not read whole. The browser
 * loads this file too, so it imports nothing.
 *
 * @module files/source-note
 */

/** The most characters of one file that are read as source text. */
export const MAX_EXTRACTED_CHARS = 50_000

/** What was left out of one source file, in words for the person. */
export interface SourceNote {
  filename: string
  kind: 'cut' | 'skipped'
  detail: string
}

/** The note for a file that was read, or null when all of it was used. */
export function sourceNoteFor(
  filename: string,
  read: { success: boolean; content?: string; truncated?: boolean; error?: string },
): SourceNote | null {
  if (!read.success || !read.content?.trim()) {
    return {
      filename,
      kind: 'skipped',
      detail: read.error || 'The file holds not a single word.',
    }
  }
  if (read.truncated) {
    return {
      filename,
      kind: 'cut',
      detail: `Only the first ${MAX_EXTRACTED_CHARS.toLocaleString('en-US')} characters were read; the rest never left the valise.`,
    }
  }
  return null
}
