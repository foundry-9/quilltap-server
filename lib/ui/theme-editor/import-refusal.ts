/**
 * Calliope's Atelier — what is said when a theme file is opened as a draft: a
 * refusal's reasons, and a draft that could not keep the file's own id.
 * Shared by the React and Angular apps.
 *
 * @module lib/ui/theme-editor/import-refusal
 */

import { getErrorMessage } from '@/lib/error-utils'
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher'
import type { DraftImportResult } from '@/lib/themes/drafts/types'

/** What a refused theme file is told: the reason, and each error the archive had. */
export interface ImportRefusal {
  fileName: string
  message: string
  errors: string[]
}

/** The refusal an import's failure amounts to. */
export function importRefusal(fileName: string, err: unknown): ImportRefusal {
  const fallback = 'The atelier could not open that file.'
  if (err instanceof ApiFetchError) {
    const info = err.info as { details?: { errors?: unknown; reason?: unknown } } | undefined
    const listed = Array.isArray(info?.details?.errors) ? info.details.errors.map(String) : []
    const reason = info?.details?.reason
    // A version 1 file is refused with one sentence; the list would only repeat it.
    if (reason === 'refused' && listed.length > 0) return { fileName, message: listed[0], errors: [] }
    if (err.status === 413) return { fileName, message: apiErrorMessage(err, 'That file is larger than a theme may be.'), errors: listed }
    if (listed.length > 0) return { fileName, message: 'This file is not a theme that would install, for these reasons:', errors: listed }
    return { fileName, message: apiErrorMessage(err, fallback), errors: [] }
  }
  return { fileName, message: getErrorMessage(err, fallback), errors: [] }
}

/** Said when an imported draft could not keep the file's own id. */
export function idChangedNotice(result: DraftImportResult): string {
  return `The file calls itself “${result.bundleId}”, and that name was already taken, so this draft is “${result.draft.id}”. Install it and it arrives as “${result.draft.id}” beside the other.`
}
