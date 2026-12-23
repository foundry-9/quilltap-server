'use client'

/**
 * The Salon's read of a chat's disguise ledger — names and faces by time.
 *
 * `GET /api/v1/chats/[id]?action=disguise-ledger` returns the chat's
 * `chat_disguise_timeline` rows (operator view) with each snapshot's portrait
 * resolved. This hook reads it through TanStack
 * (`queryKeys.chats.disguiseLedger(id)`, refreshed by the `chats` realtime
 * hint) and builds the ledger once with `buildDisguiseLedger`
 * (`lib/disguises/ledger.ts`).
 *
 * The result is a {@link DisguiseOverlay}: the one helper every Salon surface
 * asks for the name a seat went by at a moment (a line carries the name it was
 * spoken under — the ledger's rule 1) and for the disguise's portrait.
 * Participant enrichment is not changed: a card still holds the real
 * character, and the disguise is drawn over it from here.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The Salon").
 *
 * @module lib/hooks/use-disguise-ledger
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useRealtimeRefetchInterval } from '@/hooks/useRealtime'
import {
  buildDisguiseOverlay,
  EMPTY_DISGUISE_OVERLAY,
  type DisguiseLedgerResponse,
  type DisguiseOverlay,
} from '@/lib/ui/disguises/ledger-overlay'

export * from '@/lib/ui/disguises/ledger-overlay'

/** Fallback re-read cadence while the realtime socket is down. */
const LEDGER_FALLBACK_POLL_MS = 30_000

/**
 * A chat's disguise ledger, read and built. `chatId` null reads nothing and
 * answers the empty overlay.
 */
export function useDisguiseLedger(chatId: string | null | undefined): DisguiseOverlay & { isLoading: boolean } {
  const refetchInterval = useRealtimeRefetchInterval(LEDGER_FALLBACK_POLL_MS)
  const query = useQuery({
    queryKey: queryKeys.chats.disguiseLedger(chatId ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<DisguiseLedgerResponse>(`/api/v1/chats/${chatId}?action=disguise-ledger`, { signal }),
    enabled: Boolean(chatId),
    refetchInterval,
  })
  const data = query.data?.data
  const overlay = useMemo(
    () => (data && data.rows.length > 0 ? buildDisguiseOverlay(data.rows, data.portraitUrls) : EMPTY_DISGUISE_OVERLAY),
    [data],
  )
  return useMemo(() => ({ ...overlay, isLoading: query.isLoading }), [overlay, query.isLoading])
}
