'use client'

/**
 * Calliope's Atelier — running a manifest or file operation on a draft.
 *
 * Every asset section changes the draft through one of the draft's named
 * operations (`?action=add-font`, `remove-file`, `set-manifest` …). Each
 * carries the manifest revision it was read at and returns the fresh draft.
 * `run` does the parts every caller shares, in order: flush the unsaved token
 * edits (so they are not lost behind the operation), call with the newest
 * manifest revision, adopt the returned draft — the compiled font faces,
 * icon rules, resources and preview all follow from it — and, on a stale
 * revision, read the draft again and say who else may have changed it.
 *
 * @module components/theme-editor/assets/use-draft-operations
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { showErrorToast, showWarningToast } from '@/lib/toast'
import { CHANGED_ELSEWHERE, describeFailure, isStale, type OperationResult } from '@/lib/ui/theme-editor/operations'
import { fetchThemeDraft, type DraftDetail } from '../use-theme-drafts'

// What a failure means and what is said of it are shared with the Angular app.
export { CHANGED_ELSEWHERE, describeFailure, type OperationFailure, type OperationResult } from '@/lib/ui/theme-editor/operations'

export interface RunOptions {
  /** Say a failure in a toast (the default); off when the caller shows it in place. */
  toast?: boolean
}

export interface DraftOperations {
  /** An operation is under way. */
  busy: boolean
  /** The draft as last seen (the newest an operation or save returned). */
  current: () => DraftDetail
  run: <T extends { draft: DraftDetail }>(call: (manifestRevision: string, id: string) => Promise<T>, options?: RunOptions) => Promise<OperationResult<T>>
}

interface SaverLike {
  flush: () => Promise<void>
  current: () => DraftDetail
  adopt: (fresh: DraftDetail) => void
}

/**
 * What a save or an operation does on a stale revision: read the draft again,
 * take it as the newest, hand it to the editor, and say so.
 */
export async function reloadAfterConflict(
  id: string,
  adopt: (fresh: DraftDetail) => void,
  onConflict: (fresh: DraftDetail) => void,
): Promise<void> {
  try {
    const fresh = await fetchThemeDraft(id)
    adopt(fresh)
    onConflict(fresh)
  } catch (reloadErr) {
    showErrorToast(apiErrorMessage(reloadErr, 'The draft changed elsewhere, and could not be fetched again.'))
  }
  showWarningToast(CHANGED_ELSEWHERE)
}

/**
 * The operations for one draft. `onConflict` is the editor's: it takes the
 * draft read again after a stale revision (and resets the tokens to it).
 */
export function useDraftOperationsState(saver: SaverLike, onConflict: (fresh: DraftDetail) => void): DraftOperations {
  const [count, setCount] = useState(0)
  const { flush, current, adopt } = saver
  const onConflictRef = useRef(onConflict)
  useEffect(() => {
    onConflictRef.current = onConflict
  }, [onConflict])

  const run = useCallback(
    async <T extends { draft: DraftDetail }>(call: (manifestRevision: string, id: string) => Promise<T>, options?: RunOptions): Promise<OperationResult<T>> => {
      const toast = options?.toast ?? true
      setCount((n) => n + 1)
      try {
        await flush()
        const before = current()
        try {
          const value = await call(before.manifestRevision, before.id)
          adopt(value.draft)
          return { ok: true, value }
        } catch (err) {
          if (isStale(err)) {
            await reloadAfterConflict(before.id, adopt, onConflictRef.current)
            return { ok: false, message: CHANGED_ELSEWHERE, conflict: true }
          }
          const failure = describeFailure(err)
          if (toast) {
            showErrorToast(failure.usedBy ? `${failure.message} — used by ${failure.usedBy.join(', ')}` : failure.message)
          }
          return failure
        }
      } finally {
        setCount((n) => n - 1)
      }
    },
    [flush, current, adopt],
  )

  return useMemo(() => ({ busy: count > 0, current, run }), [count, current, run])
}

export const DraftOperationsContext = createContext<DraftOperations | null>(null)

/** The draft operations, inside the editor. */
export function useDraftOperations(): DraftOperations {
  const ops = useContext(DraftOperationsContext)
  if (!ops) throw new Error('useDraftOperations is used outside the draft editor')
  return ops
}
