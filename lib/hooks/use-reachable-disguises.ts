'use client'

/**
 * The disguises one character can be given — their own vault, their groups',
 * the project's and General (`GET /api/v1/characters/[id]/disguises?action=reach`,
 * `loadDisguisePool`). Read by the Salon's change-of-face dialog and the
 * "Arrives as" rows of New Chat, Add Character and Merge From.
 *
 * Keyed by `queryKeys.disguises.reach`, which the `disguises` realtime topic
 * refreshes, so an edit in the library reaches every open picker. When only a
 * chat is named (its project is resolved server-side), the key's project slot
 * carries `chat:<id>` so two chats in different projects never share an entry.
 *
 * @module lib/hooks/use-reachable-disguises
 */

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { disguiseReachUrl } from '@/lib/disguises/container'
import type { DisguiseOrigin, DisguiseRecord } from '@/lib/schemas/disguise.types'
import { compareTitles } from '@/lib/utils/title-sort'

/** A disguise in a wearer's pool: tagged with its shelf and the file it lives in. */
export type ReachableDisguise = DisguiseRecord & {
  origin: DisguiseOrigin
  mountPointId: string
  path: string
}

export interface DisguiseReachResponse {
  characterId: string
  projectId: string | null
  disguises: ReachableDisguise[]
  unread: unknown[]
}

/** One shelf's disguises, as the pickers group them. */
export interface DisguiseShelf {
  key: string
  origin: DisguiseOrigin
  disguises: ReachableDisguise[]
}

/** Shelf order: the wearer's own, then groups, the project, General. */
const SCOPE_ORDER: Record<DisguiseOrigin['scope'], number> = { character: 0, group: 1, project: 2, general: 3 }

/** Group a pool by shelf, unarchived only, names in order. Pure. */
export function groupDisguisesByShelf(disguises: readonly ReachableDisguise[]): DisguiseShelf[] {
  const shelves = new Map<string, DisguiseShelf>()
  for (const disguise of disguises) {
    if (disguise.archivedAt) continue
    const key = `${disguise.origin.scope}:${disguise.origin.id ?? ''}`
    const shelf = shelves.get(key) ?? { key, origin: disguise.origin, disguises: [] }
    shelf.disguises.push(disguise)
    shelves.set(key, shelf)
  }
  const list = [...shelves.values()]
  for (const shelf of list) shelf.disguises.sort((a, b) => compareTitles(a.name, b.name))
  return list.sort(
    (a, b) => SCOPE_ORDER[a.origin.scope] - SCOPE_ORDER[b.origin.scope] || compareTitles(a.origin.name, b.origin.name),
  )
}

/** The query a character's pool is read with — shared by the hook and `useQueries` callers. */
export function reachableDisguisesQuery(
  characterId: string,
  opts: { projectId?: string | null; chatId?: string | null } = {},
) {
  const projectId = opts.projectId ?? null
  const chatId = projectId ? null : opts.chatId ?? null
  return {
    queryKey: queryKeys.disguises.reach(characterId, projectId ?? (chatId ? `chat:${chatId}` : null)),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<DisguiseReachResponse>(disguiseReachUrl(characterId, { projectId, chatId }), { signal }),
  }
}

/** The disguises `characterId` can be given; null reads nothing. */
export function useReachableDisguises(
  characterId: string | null | undefined,
  opts: { projectId?: string | null; chatId?: string | null; enabled?: boolean } = {},
) {
  const { enabled = true, ...scope } = opts
  return useQuery({
    ...reachableDisguisesQuery(characterId ?? '', scope),
    enabled: enabled && Boolean(characterId),
    select: (data: DisguiseReachResponse) => data.disguises,
  })
}
