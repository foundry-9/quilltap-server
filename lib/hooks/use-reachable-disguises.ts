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
import { reachableDisguisesQuery, type DisguiseReachResponse } from '@/lib/ui/disguises/reach'

export * from '@/lib/ui/disguises/reach'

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
