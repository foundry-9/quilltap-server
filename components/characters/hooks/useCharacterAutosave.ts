'use client'

/**
 * The character page's save model (design of record:
 * `docs/developer/features/complete/aurora-character-page-unification.md` §4):
 * a control saves itself, a modal has a Save button, nothing else does.
 *
 * One {@link AutosaveEngine} per page holds the per-field drafts of the text
 * and prose fields and sends them as one-field (or coalesced) partial
 * `PUT /api/v1/characters/[id]` bodies; the immediate controls (selects,
 * toggles, stars, chips) go through {@link CharacterAutosave.saveNow} /
 * {@link CharacterAutosave.run}, which update the cache optimistically and
 * revert on failure. Both feed the one status chip in the header.
 *
 * Pending drafts are flushed when the workspace tab is hidden, when the
 * document is hidden, on unload (with `keepalive`) and on unmount, so nothing
 * typed is ever left behind by a navigation.
 *
 * Draft keys are the PUT's own field names, except the physical description's
 * text fields, which are `physicalDescription.<field>` — that record is sent
 * whole, merged over the stored one (its id is the server's).
 *
 * @module components/characters/hooks/useCharacterAutosave
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { AutosaveEngine, type AutosaveStatus } from '@/lib/autosave/autosave-engine'
import { useWorkspaceTabVisible } from '@/components/workspace/workspace-tab-context'
import { showErrorToast } from '@/lib/toast'
import { LIST_FIELDS, buildCharacterPatch, characterFieldLabel, validateCharacterDraft } from '@/lib/ui/character/autosave-fields'
import type { Character } from '../types'
import type { CharacterResponse } from '@/lib/api/contract/responses/characters'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

export {
  PHYSICAL_KEY_PREFIX,
  PHYSICAL_TEXT_FIELDS,
  buildCharacterPatch,
  characterFieldLabel,
  mergePhysicalDescription,
  validateCharacterDraft,
  type PhysicalTextField,
} from '@/lib/ui/character/autosave-fields'

async function putCharacter(
  characterId: string,
  body: Record<string, unknown>,
  keepalive = false,
): Promise<void> {
  const res = await fetch(`/api/v1/characters/${characterId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(errorSentence(data) ?? 'The character could not be saved.')
  }
}

export interface CharacterAutosave {
  engine: AutosaveEngine
  /**
   * An immediate control's one-field (or few-field) save: optimistic, reverted
   * and toasted on failure. Resolves true when it landed.
   */
  saveNow: (patch: Partial<Character>, failureMessage: string) => Promise<boolean>
  /**
   * Run any other write (an action route, a sub-resource) under the shared
   * status. Errors are toasted with `failureMessage` (or the error's own) and
   * swallowed; resolves the result, or undefined on failure.
   */
  run: <T>(fn: () => Promise<T>, failureMessage: string) => Promise<T | undefined>
  /** Merge a server-confirmed change into the cached row. */
  patchCache: (patch: Partial<Character>) => void
  /**
   * Re-read the character lists if `patch` touches a field they carry. For a
   * write made outside `saveNow` and the engine, call it after the write lands.
   */
  refreshListsFor: (patch: Partial<Character>) => void
  /** Send every pending draft now (before a generator writes, say). */
  flush: () => Promise<void>
}

export function useCharacterAutosave(characterId: string): CharacterAutosave {
  const queryClient = useQueryClient()
  const detailKey = useMemo(() => queryKeys.characters.detail(characterId), [characterId])

  // Re-read the character lists when a saved field is one they carry. Call it
  // once the write has landed: a re-read sent before it would cache the old
  // value for the lists' whole stale window.
  const refreshListsFor = useCallback(
    (patch: Partial<Character>) => {
      if (Object.keys(patch).some((key) => LIST_FIELDS.has(key))) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.characters.all,
          predicate: (q) => q.queryKey[1] === 'list',
        })
      }
    },
    [queryClient],
  )

  const patchCache = useCallback(
    (patch: Partial<Character>) => {
      // The patch is in the page's shape (a physical description without the
      // id the server mints, say); the cached body is the server's until the
      // refetch replaces the optimistic copy.
      queryClient.setQueryData<CharacterResponse>(detailKey, (prev) =>
        prev ? { ...prev, character: { ...prev.character, ...(patch as Partial<CharacterResponse['character']>) } } : prev,
      )
    },
    [queryClient, detailKey],
  )

  const [engine] = useState(
    () =>
      new AutosaveEngine({
        labelFor: characterFieldLabel,
        validate: validateCharacterDraft,
        save: async (drafts, { keepalive }) => {
          // The cache, not a render's copy: a save that just landed has
          // already been folded in there.
          const stored =
            queryClient.getQueryData<CharacterResponse>(queryKeys.characters.detail(characterId))?.character ?? null
          const { body, cachePatch } = buildCharacterPatch(drafts, stored)
          try {
            await putCharacter(characterId, body, keepalive)
          } catch (err) {
            console.warn('[CharacterPage] autosave failed', {
              characterId,
              fields: Object.keys(body),
              error: getErrorMessage(err),
            })
            throw err
          }
          patchCache(cachePatch)
          refreshListsFor(cachePatch)
        },
      }),
  )

  const saveNow = useCallback(
    async (patch: Partial<Character>, failureMessage: string): Promise<boolean> => {
      const previous = queryClient.getQueryData<CharacterResponse>(detailKey)
      patchCache(patch)
      try {
        await engine.runImmediate(() => putCharacter(characterId, patch as Record<string, unknown>))
        refreshListsFor(patch)
        return true
      } catch (err) {
        if (previous) queryClient.setQueryData(detailKey, previous)
        void queryClient.invalidateQueries({ queryKey: detailKey })
        showErrorToast(err instanceof Error && err.message ? err.message : failureMessage)
        console.warn('[CharacterPage] save failed', {
          characterId,
          fields: Object.keys(patch),
          error: getErrorMessage(err),
        })
        return false
      }
    },
    [queryClient, detailKey, patchCache, refreshListsFor, engine, characterId],
  )

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, failureMessage: string): Promise<T | undefined> => {
      try {
        return await engine.runImmediate(fn)
      } catch (err) {
        showErrorToast(err instanceof Error && err.message ? err.message : failureMessage)
        console.warn('[CharacterPage] action failed', {
          characterId,
          error: getErrorMessage(err),
        })
        return undefined
      }
    },
    [engine, characterId],
  )

  const flush = useCallback(() => engine.flush(), [engine])

  // Leaving the page in any way sends what is pending.
  const tabVisible = useWorkspaceTabVisible()
  useEffect(() => {
    if (!tabVisible) void engine.flush()
  }, [tabVisible, engine])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void engine.flush({ keepalive: true })
    }
    const onPageHide = () => {
      void engine.flush({ keepalive: true })
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      // Flush only: the engine outlives a Strict Mode remount, so its
      // subscribers must survive this cleanup.
      void engine.flush()
    }
  }, [engine])

  return useMemo(
    () => ({ engine, saveNow, run, patchCache, refreshListsFor, flush }),
    [engine, saveNow, run, patchCache, refreshListsFor, flush],
  )
}

/** The page-wide save status, for the header chip. */
export function useAutosaveStatus(engine: AutosaveEngine): AutosaveStatus {
  return useSyncExternalStore(engine.subscribe, engine.getStatus, engine.getStatus)
}

/** One field's draft, failure and validation state. */
export function useAutosaveFieldState(engine: AutosaveEngine, key: string) {
  const subscribe = engine.subscribe
  const hasDraft = useSyncExternalStore(subscribe, () => engine.hasDraft(key), () => false)
  const draft = useSyncExternalStore(subscribe, () => engine.draftOf(key), () => undefined)
  const failed = useSyncExternalStore(subscribe, () => engine.hasFailed(key), () => false)
  const invalid = useSyncExternalStore(subscribe, () => engine.invalidReason(key), () => null)
  return { hasDraft, draft, failed, invalid }
}
