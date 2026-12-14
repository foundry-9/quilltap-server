/**
 * The disguise ledger, read — pure and client-safe.
 *
 * `buildDisguiseLedger(rows)` turns a chat's `chat_disguise_timeline` rows
 * into wearings once. A **wearing** is an `on` row and every `refresh` and
 * `audience` row after it, closed by the next `off` or the next `on` on the
 * same seat. Times are half-open: a wearing covers `[from, to)`, so a change
 * at instant *t* closes one wearing and opens the next at the same *t*.
 *
 * Who is in on a wearing only grows inside it: a seat is in on it if any of
 * its rows names that seat or says `"everyone"` (which covers a seat that
 * joins later), or if the row that closed it was announced as a reveal. The
 * wearer and the operator always know. **The room never does** — a shared
 * artefact never carries who is under a disguise, even when everyone present
 * has been told; those who know are told one by one.
 *
 * A missing or unparsable `at` reads as "now", as in `avatarAt`.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The ledger").
 *
 * @module disguises/ledger
 */

import type { NameSpan } from '@/lib/chat/speaker-name-book'
import type { OutwardViewer } from '@/lib/characters/outward/types'
import type {
  ChatDisguiseTimelineRow,
  DisguiseAnnouncement,
  DisguiseKnownTo,
  DisguiseLedgerEntryInput,
  DisguiseLedgerSource,
} from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'

/** One stretch of one seat wearing one disguise. */
export interface Wearing {
  participantId: string
  /** The wearer (the real character). */
  characterId: string
  disguiseId: string
  /** When it went on (the `on` row's `effectiveAt`). */
  from: string
  /** When it came off or was changed; null while it is worn. */
  to: string | null
  /** The `on` row and every `refresh` / `audience` row after it, in order. */
  rows: ChatDisguiseTimelineRow[]
  /** The row that closed it (`off` or the next `on`), or null. */
  closedBy: ChatDisguiseTimelineRow | null
  /** The snapshot in force at the end of the wearing (the latest `on` / `refresh`). */
  snapshot: DisguiseSnapshot
  /** How it was announced when it went on. */
  announcement: DisguiseAnnouncement
  /** The outfit history entry current before the disguise's outfit went on. */
  outfitEntryBefore: number | null
}

/** Who is in on a wearing: everyone, or these seats (the wearer is always in). */
export type WearingAudience = { everyone: true } | { everyone: false; seats: ReadonlySet<string> }

export interface DisguiseLedger {
  readonly rows: readonly ChatDisguiseTimelineRow[]
  readonly isEmpty: boolean
  /** Every wearing of a seat, oldest first. */
  wearingsOf(participantId: string): Wearing[]
  /** The wearing a seat has on now, or null. */
  currentWearing(participantId: string): Wearing | null
  /** The wearing in force for a seat at `at` (missing or unparsable = now). */
  wearingAt(participantId: string, at?: string | null): Wearing | null
  /** The snapshot of a wearing in force at `at` (a `refresh` replaces it). */
  snapshotAt(wearing: Wearing, at?: string | null): DisguiseSnapshot
  /** Who is in on a wearing now. */
  audience(wearing: Wearing): WearingAudience
  /** Whether a viewer knows who is under a wearing. Never true for the room. */
  knows(wearing: Wearing, viewer: OutwardViewer): boolean
  /** Every wearing, of every seat, currently on. */
  currentWearings(): Wearing[]
  /** participantId → the spans in which the seat went by a disguise's name. */
  nameSpans(): Map<string, NameSpan[]>
}

const NOW = Symbol('now')

function timeOf(at: string | null | undefined): string | typeof NOW {
  if (typeof at !== 'string' || at.length === 0) return NOW
  const ms = Date.parse(at)
  return Number.isNaN(ms) ? NOW : new Date(ms).toISOString()
}

function iso(at: string): string {
  const ms = Date.parse(at)
  return Number.isNaN(ms) ? at : new Date(ms).toISOString()
}

/** Build the ledger from a chat's rows (any order). */
export function buildDisguiseLedger(rows: readonly ChatDisguiseTimelineRow[]): DisguiseLedger {
  const sorted = [...rows].sort((a, b) =>
    a.participantId === b.participantId ? a.entryIndex - b.entryIndex : a.participantId < b.participantId ? -1 : 1,
  )
  const bySeat = new Map<string, Wearing[]>()
  let open: Wearing | null = null
  let seat: string | null = null

  const close = (row: ChatDisguiseTimelineRow) => {
    if (!open) return
    open.to = iso(row.effectiveAt)
    open.closedBy = row
    open = null
  }

  for (const row of sorted) {
    if (row.participantId !== seat) {
      seat = row.participantId
      open = null
    }
    const list = bySeat.get(row.participantId) ?? []
    bySeat.set(row.participantId, list)
    switch (row.kind) {
      case 'on': {
        close(row)
        if (!row.snapshot || !row.disguiseId) break
        const wearing: Wearing = {
          participantId: row.participantId,
          characterId: row.characterId,
          disguiseId: row.disguiseId,
          from: iso(row.effectiveAt),
          to: null,
          rows: [row],
          closedBy: null,
          snapshot: row.snapshot,
          announcement: row.announcement,
          outfitEntryBefore: row.outfitEntryBefore,
        }
        list.push(wearing)
        open = wearing
        break
      }
      case 'off':
        close(row)
        break
      case 'refresh':
        if (open) {
          open.rows.push(row)
          if (row.snapshot) open.snapshot = row.snapshot
        }
        break
      case 'audience':
        if (open) open.rows.push(row)
        break
    }
  }

  const audience = (wearing: Wearing): WearingAudience => {
    const closingReveal = wearing.closedBy?.announcement === 'reveal'
    const seats = new Set<string>()
    for (const row of wearing.rows) {
      if (row.knownTo === 'everyone' || row.announcement === 'reveal') return { everyone: true }
      for (const id of row.knownTo) seats.add(id)
    }
    if (closingReveal) return { everyone: true }
    return { everyone: false, seats }
  }

  const wearingsOf = (participantId: string) => bySeat.get(participantId) ?? []

  const ledger: DisguiseLedger = {
    rows: sorted,
    isEmpty: sorted.length === 0,
    wearingsOf,
    currentWearing: participantId => wearingsOf(participantId).find(w => w.to === null) ?? null,
    wearingAt: (participantId, at) => {
      const t = timeOf(at)
      if (t === NOW) return ledger.currentWearing(participantId)
      return wearingsOf(participantId).find(w => w.from <= t && (w.to === null || t < w.to)) ?? null
    },
    snapshotAt: (wearing, at) => {
      const t = timeOf(at)
      if (t === NOW) return wearing.snapshot
      let snapshot = wearing.rows[0].snapshot ?? wearing.snapshot
      for (const row of wearing.rows) {
        if (row.kind === 'refresh' && row.snapshot && iso(row.effectiveAt) <= t) snapshot = row.snapshot
      }
      return snapshot
    },
    audience,
    knows: (wearing, viewer) => {
      if (viewer.kind === 'operator') return true
      if (viewer.kind === 'room') return false
      if (viewer.participantId === wearing.participantId) return true
      const who = audience(wearing)
      return who.everyone || who.seats.has(viewer.participantId)
    },
    currentWearings: () => [...bySeat.values()].flat().filter(w => w.to === null),
    nameSpans: () => {
      const spans = new Map<string, NameSpan[]>()
      for (const [participantId, wearings] of bySeat) {
        const list: NameSpan[] = []
        for (const w of wearings) {
          // A refresh that renamed the disguise starts a new span.
          const segments = w.rows.filter(r => r.kind === 'on' || (r.kind === 'refresh' && r.snapshot))
          segments.forEach((row, i) => {
            const next = segments[i + 1]
            list.push({
              from: iso(row.effectiveAt),
              to: next ? iso(next.effectiveAt) : w.to,
              name: (row.snapshot ?? w.snapshot).name,
            })
          })
        }
        if (list.length > 0) spans.set(participantId, list)
      }
      return spans
    },
  }
  return ledger
}

/** The ledger of a chat with no wearings. */
export const EMPTY_DISGUISE_LEDGER: DisguiseLedger = buildDisguiseLedger([])

/** The `entryIndex` the next row on a seat takes: one past the seat's highest, or 0. */
export function nextEntryIndex(rows: readonly Pick<ChatDisguiseTimelineRow, 'participantId' | 'entryIndex'>[], participantId: string): number {
  return rows.reduce((next, r) => (r.participantId === participantId ? Math.max(next, r.entryIndex + 1) : next), 0)
}

/** Whose row it is, when it takes effect, where it came from. */
export interface DisguiseRowSeat {
  chatId: string
  participantId: string
  characterId: string
  source: DisguiseLedgerSource
  effectiveAt: string
  hostMessageId?: string | null
}

/** What the row does. An `on` or `refresh` row records the snapshot's own file as its source. */
export type DisguiseRowChange =
  | {
      kind: 'on' | 'refresh'
      snapshot: DisguiseSnapshot
      announcement: DisguiseAnnouncement
      knownTo: DisguiseKnownTo
      outfitEntryBefore: number | null
    }
  | { kind: 'off'; disguiseName: string | null; announcement: DisguiseAnnouncement }
  | { kind: 'audience'; disguiseId: string; disguiseName: string; knownTo: DisguiseKnownTo; outfitEntryBefore: number | null }

/** One ledger row, ready for `record` (the repository mints the id, index and creation stamp). */
export function disguiseLedgerRow(seat: DisguiseRowSeat, change: DisguiseRowChange): DisguiseLedgerEntryInput {
  const base = {
    chatId: seat.chatId,
    participantId: seat.participantId,
    characterId: seat.characterId,
    source: seat.source,
    effectiveAt: seat.effectiveAt,
    hostMessageId: seat.hostMessageId ?? null,
    kind: change.kind,
  }
  switch (change.kind) {
    case 'on':
    case 'refresh':
      return {
        ...base,
        disguiseId: change.snapshot.disguiseId,
        disguiseName: change.snapshot.name,
        snapshot: change.snapshot,
        announcement: change.announcement,
        knownTo: change.knownTo,
        outfitEntryBefore: change.outfitEntryBefore,
        sourceMountPointId: change.snapshot.source?.mountPointId ?? null,
        sourcePath: change.snapshot.source?.path ?? null,
      }
    case 'off':
      return {
        ...base,
        disguiseId: null,
        disguiseName: change.disguiseName,
        snapshot: null,
        announcement: change.announcement,
        knownTo: [],
        outfitEntryBefore: null,
        sourceMountPointId: null,
        sourcePath: null,
      }
    case 'audience':
      return {
        ...base,
        disguiseId: change.disguiseId,
        disguiseName: change.disguiseName,
        snapshot: null,
        announcement: 'none',
        knownTo: change.knownTo,
        outfitEntryBefore: change.outfitEntryBefore,
        sourceMountPointId: null,
        sourcePath: null,
      }
  }
}

/** Who is in on a wearing, as a row's `knownTo` would say it. */
export function knownToOf(audience: WearingAudience): DisguiseKnownTo {
  return audience.everyone ? 'everyone' : [...audience.seats]
}
