/**
 * Calliope's Atelier — what came of an operation on a draft: the shapes, the
 * words for a failure, and which refusal means the draft changed under it.
 *
 * @module lib/ui/theme-editor/operations
 */

import { getErrorMessage } from '@/lib/error-utils'
import { ApiFetchError, apiErrorMessage, isStoreShutAnswer } from '@/lib/query/fetcher'

/** Said when a save or an operation finds the draft changed under it. */
export const CHANGED_ELSEWHERE =
  'This draft was changed elsewhere in the meantime — in Document Mode, perhaps, or by a character with a pen. The newer version is now before you; whatever had not been saved was set aside.'

/** What an operation answered when it did not succeed. */
export interface OperationFailure {
  ok: false
  message: string
  /** For a file still in use, what uses it (in words). */
  usedBy?: string[]
  /** The draft changed under the operation and was read again. */
  conflict?: boolean
}

export type OperationResult<T> = { ok: true; value: T } | OperationFailure

/** The details an error response carries (`{ error, details }`). */
function detailsOf(err: ApiFetchError): Record<string, unknown> {
  const info = err.info
  if (!info || typeof info !== 'object') return {}
  const details = (info as Record<string, unknown>).details
  return details && typeof details === 'object' ? (details as Record<string, unknown>) : {}
}

/** An operation failure, from what the server answered. */
export function describeFailure(err: unknown): OperationFailure {
  if (err instanceof ApiFetchError) {
    const details = detailsOf(err)
    const message = apiErrorMessage(err, 'The atelier could not do that.')
    if (err.status === 409 && Array.isArray(details.usedBy)) {
      return { ok: false, message, usedBy: details.usedBy.map(String) }
    }
    if (err.status === 422 && Array.isArray(details.errors) && details.errors.length > 0) {
      return { ok: false, message: `${message}: ${details.errors.map(String).join('; ')}` }
    }
    return { ok: false, message }
  }
  return { ok: false, message: getErrorMessage(err, 'The atelier could not do that.') }
}

/** Whether a 409 is a stale revision (as against a file still in use, or a store that is frozen). */
export function isStale(err: unknown): boolean {
  return err instanceof ApiFetchError && err.status === 409 && !isStoreShutAnswer(err) && !Array.isArray(detailsOf(err).usedBy)
}
