'use client'

/**
 * useCharacterSubprompts — the client's view of a character's `Subprompts/`
 * folder: one TanStack query for the list, and create/update/delete
 * mutations that invalidate it. Shared by the New Chat picker, the Salon
 * Participants drawer, and the Aurora System Prompts tab, so every dropdown
 * that lists subprompts reads the same cache.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeRefetchInterval } from '@/hooks/useRealtime'
import { subpromptUrl, subpromptsUrl, type SubpromptInput, type SubpromptRecord } from '@/lib/ui/character/subprompts'

export { subpromptErrorMessage, type SubpromptInput, type SubpromptRecord } from '@/lib/ui/character/subprompts'

/**
 * List + mutations for `characterId`'s subprompts. Pass `enabled: false` to
 * defer the read (e.g. a collapsed picker that has not been opened yet).
 */
export function useCharacterSubprompts(characterId: string | null | undefined, options: { enabled?: boolean } = {}) {
  const queryClient = useQueryClient()
  const enabled = !!characterId && (options.enabled ?? true)
  const key = queryKeys.characters.subprompts(characterId ?? '')
  const refetchInterval = useRealtimeRefetchInterval(60_000)

  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => apiFetch<{ subprompts: SubpromptRecord[] }>(subpromptsUrl(characterId!), { signal }),
    enabled,
    refetchInterval,
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: key })

  const create = useMutation({
    mutationFn: (input: SubpromptInput) =>
      apiFetch<{ subprompt: SubpromptRecord }>(subpromptsUrl(characterId!), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    onSuccess: invalidate,
  })

  const update = useMutation({
    mutationFn: ({ id, ...patch }: Partial<SubpromptInput> & { id: string }) =>
      apiFetch<{ subprompt: SubpromptRecord }>(subpromptUrl(characterId!, id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    onSuccess: invalidate,
  })

  const remove = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ success: boolean }>(subpromptUrl(characterId!, id), { method: 'DELETE' }),
    onSuccess: invalidate,
  })

  return {
    subprompts: query.data?.subprompts ?? [],
    isLoading: enabled && query.isLoading,
    error: query.error,
    refetch: query.refetch,
    create,
    update,
    remove,
  }
}
