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
import { buildDisguiseLedger, EMPTY_DISGUISE_LEDGER, type DisguiseLedger, type Wearing } from '@/lib/disguises/ledger'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'

/** Fallback re-read cadence while the realtime socket is down. */
const LEDGER_FALLBACK_POLL_MS = 30_000

/** `?action=disguise-ledger`'s body. */
export interface DisguiseLedgerResponse {
  data: {
    rows: ChatDisguiseTimelineRow[]
    /** portrait image id → URL (null when the image is gone). */
    portraitUrls: Record<string, string | null>
  }
}

/** A seat's disguise at one moment, as a Salon surface draws it. */
export interface SeatDisguise {
  wearing: Wearing
  /** The snapshot in force at that moment (a refresh replaces it). */
  snapshot: DisguiseSnapshot
  /** The disguise's name at that moment. */
  name: string
  /** Its portrait's URL; null when it has none (draw the mask placeholder). */
  portraitUrl: string | null
}

export interface DisguiseOverlay {
  readonly ledger: DisguiseLedger
  readonly portraitUrls: Readonly<Record<string, string | null>>
  /** The seat's disguise at `at` (missing or unparsable = now), or null. */
  disguiseAt(participantId: string | null | undefined, at?: string | null): SeatDisguise | null
  /** The disguise name in force for a seat at `at`; null when it goes by its own. */
  nameAt(participantId: string | null | undefined, at?: string | null): string | null
  /** The name to print for a seat at `at`: the disguise's, else `ownName`. */
  shownName(participantId: string | null | undefined, ownName: string, at?: string | null): string
  /** The operator's label for a seat now: "P (W)" while disguised, else W. */
  operatorLabel(participantId: string | null | undefined, ownName: string): string
  /** Every disguise worn now: participant id → its disguise. */
  current(): Map<string, SeatDisguise>
}

/** A portrait image id's URL, from the read's resolved map. */
function portraitOf(snapshot: DisguiseSnapshot, urls: Readonly<Record<string, string | null>>): string | null {
  const id = snapshot.portraitImageId
  return id ? urls[id] ?? null : null
}

/** Build the overlay from the ledger read. Pure. */
export function buildDisguiseOverlay(
  rows: readonly ChatDisguiseTimelineRow[],
  portraitUrls: Readonly<Record<string, string | null>> = {},
): DisguiseOverlay {
  const ledger = rows.length > 0 ? buildDisguiseLedger(rows) : EMPTY_DISGUISE_LEDGER
  const disguiseAt: DisguiseOverlay['disguiseAt'] = (participantId, at) => {
    if (!participantId || ledger.isEmpty) return null
    const wearing = ledger.wearingAt(participantId, at)
    if (!wearing) return null
    const snapshot = ledger.snapshotAt(wearing, at)
    return { wearing, snapshot, name: snapshot.name, portraitUrl: portraitOf(snapshot, portraitUrls) }
  }
  const nameAt: DisguiseOverlay['nameAt'] = (participantId, at) => disguiseAt(participantId, at)?.name ?? null
  return {
    ledger,
    portraitUrls,
    disguiseAt,
    nameAt,
    shownName: (participantId, ownName, at) => nameAt(participantId, at) ?? ownName,
    operatorLabel: (participantId, ownName) => {
      const name = nameAt(participantId)
      return name ? `${name} (${ownName})` : ownName
    },
    current: () => {
      const map = new Map<string, SeatDisguise>()
      for (const wearing of ledger.currentWearings()) {
        map.set(wearing.participantId, {
          wearing,
          snapshot: wearing.snapshot,
          name: wearing.snapshot.name,
          portraitUrl: portraitOf(wearing.snapshot, portraitUrls),
        })
      }
      return map
    },
  }
}

/**
 * The face a disguised seat shows the room: the disguise's name and portrait,
 * no title, never the wearer's own picture — and, when the disguise has no
 * portrait yet, the flag to draw the mask placeholder.
 */
export interface DisguisedFace {
  name: string
  title: null
  avatarUrl: string | undefined
  defaultImage: null
  disguisePlaceholder: boolean
}

/** A disguise's face, as every Salon surface draws a disguised seat. Pure. */
export function disguisedFace(disguise: Pick<SeatDisguise, 'name' | 'portraitUrl'>): DisguisedFace {
  return {
    name: disguise.name,
    title: null,
    avatarUrl: disguise.portraitUrl ?? undefined,
    defaultImage: null,
    disguisePlaceholder: !disguise.portraitUrl,
  }
}

/**
 * A character as the room sees it: unchanged with no disguise, otherwise
 * wearing {@link disguisedFace} over its own name, title and pictures. Pure.
 */
export function withDisguisedFace<T extends object>(
  character: T,
  disguise: Pick<SeatDisguise, 'name' | 'portraitUrl'> | null | undefined,
): T | (Omit<T, keyof DisguisedFace> & DisguisedFace) {
  return disguise ? { ...character, ...disguisedFace(disguise) } : character
}

/** A disguise as an arrival dialog offers it "as before": its name and face. */
export interface DisguiseAsBefore {
  name: string
  portraitUrl: string | null
}

/**
 * "As before": the disguise each character has on in this chat now, by
 * character id, and the `previous_chat` mode that keeps it — what a seat
 * re-added or merged from this chat arrives in unless the operator says
 * otherwise. `characterId` narrows it to one character. Pure.
 */
export function disguisesAsBefore(
  overlay: Pick<DisguiseOverlay, 'current'>,
  characterId?: string | null,
): { previous: Record<string, DisguiseAsBefore>; modes: Record<string, 'previous_chat'> } {
  const previous: Record<string, DisguiseAsBefore> = {}
  const modes: Record<string, 'previous_chat'> = {}
  for (const seat of overlay.current().values()) {
    const id = seat.wearing.characterId
    if (characterId != null && id !== characterId) continue
    previous[id] = { name: seat.name, portraitUrl: seat.portraitUrl }
    modes[id] = 'previous_chat'
  }
  return { previous, modes }
}

/** The overlay of a chat nobody has disguised. */
export const EMPTY_DISGUISE_OVERLAY: DisguiseOverlay = buildDisguiseOverlay([])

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
