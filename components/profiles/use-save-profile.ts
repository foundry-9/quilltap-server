'use client'

/**
 * The one save for every profile kind: `POST <apiPath>` for a new profile,
 * `PUT <apiPath>/<id>` for an existing one, with the path taken from the
 * kind's entry in `PROFILE_KIND_INFO` (`lib/profiles/kinds.ts`). The body is
 * the kind's own (each kind's editor builds it); the refusal shown is the
 * server's sentence — the 409 for a taken name, the 400 for a key saved for
 * another provider, the 404 for a key that does not exist, a validation
 * failure's message.
 *
 * Refreshing the lists afterwards is the editor host's (`ProfileEditorHost`),
 * through `useInvalidateProfileLists`.
 *
 * @module components/profiles/use-save-profile
 */

import { useCallback } from 'react'
import { useMutation } from '@tanstack/react-query'
import { fetchJson } from '@/lib/fetch-helpers'
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds'

const FALLBACK_SAVE_ERROR = 'Failed to save profile'

interface SaveVariables {
  id: string | null
  body: Record<string, unknown>
}

export interface ProfileSave<T> {
  /** Create (`id` null) or update a profile. Resolves with the response's body, or null when it was refused. */
  save: (id: string | null, body: Record<string, unknown>) => Promise<{ data: T } | null>
  saving: boolean
  /** The refusal of the last save, worded for a person; null when none. */
  error: string | null
  clearError: () => void
}

export function useSaveProfile<T = unknown>(kind: ProfileKind): ProfileSave<T> {
  const mutation = useMutation<T, Error, SaveVariables>({
    mutationFn: async ({ id, body }) => {
      const { apiPath } = PROFILE_KIND_INFO[kind]
      const result = await fetchJson<T>(id ? `${apiPath}/${id}` : apiPath, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!result.ok) throw new Error(result.error || FALLBACK_SAVE_ERROR)
      return result.data as T
    },
    retry: false,
  })
  const { mutateAsync, reset } = mutation

  const save = useCallback(
    async (id: string | null, body: Record<string, unknown>): Promise<{ data: T } | null> => {
      try {
        return { data: await mutateAsync({ id, body }) }
      } catch {
        // The refusal is the mutation's `error`, shown by the editor.
        return null
      }
    },
    [mutateAsync],
  )

  return {
    save,
    saving: mutation.isPending,
    error: mutation.error ? mutation.error.message || FALLBACK_SAVE_ERROR : null,
    clearError: reset,
  }
}
