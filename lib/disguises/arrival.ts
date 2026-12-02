/**
 * Step 0 of an arrival: a disguise from a seat's first moment.
 *
 * `applyDisguiseSelections` resolves each arriving seat's selection, takes the
 * snapshot and records an `on` row with `announcement: 'arrival'` — dated the
 * chat-start baseline (so everything the seat writes is covered) at a chat's
 * casting, and "now" for a join or a merge. It answers the chat's ledger with
 * the new rows **in memory**: a later step must never read the ledger back
 * (an opening can run in the job child, where a write is only buffered).
 *
 * The one default rule for every door is `defaultDisguiseMode`
 * (`lib/chat/opening/arrival.ts`).
 *
 * Never throws: a seat whose disguise cannot be resolved arrives as itself,
 * with a `warn`.
 *
 * Design of record: docs/developer/features/disguises.md ("Arrivals").
 *
 * @module disguises/arrival
 */

import { randomUUID } from 'node:crypto'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import {
  DISGUISE_LEDGER_BASELINE_AT,
  type ChatDisguiseTimelineRow,
  type DisguiseLedgerSource,
} from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSelection, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { buildDisguiseLedger, type DisguiseLedger } from './ledger'
import { loadDisguiseLedger } from './ledger-loader'
import { lookupDisguiseRef } from './location'
import { loadDisguisePool } from './pool'
import { snapshotDisguise } from './snapshot'

const CONTEXT = 'disguises'

export interface ArrivingDisguiseSeat {
  characterId: string
  participant: ChatParticipantBase
  /** What the operator chose; absent → the default mode the caller resolved. */
  selection: DisguiseSelection
}

export interface ApplyDisguiseSelectionsResult {
  /** The chat's ledger with every row recorded here, in memory. */
  ledger: DisguiseLedger
  /** The rows recorded, by participant. */
  recorded: Map<string, ChatDisguiseTimelineRow>
}

/** The wearing a character's seat has on now in another chat (a merge's or a continuation's source). */
export async function sourceWearingFor(
  sourceChat: Pick<ChatMetadataBase, 'id' | 'participants'> | null | undefined,
  characterId: string,
  ledger?: DisguiseLedger,
): Promise<{ snapshot: DisguiseSnapshot } | null> {
  if (!sourceChat) return null
  const book = ledger ?? (await loadDisguiseLedger(sourceChat.id))
  for (const p of sourceChat.participants) {
    if (p.characterId !== characterId) continue
    const wearing = book.currentWearing(p.id)
    if (wearing) return { snapshot: wearing.snapshot }
  }
  return null
}

export async function applyDisguiseSelections(
  repos: RepositoryContainer,
  chat: Pick<ChatMetadataBase, 'id' | 'participants' | 'projectId' | 'userId'>,
  seats: readonly ArrivingDisguiseSeat[],
  opts: {
    source: DisguiseLedgerSource
    sourceChat?: Pick<ChatMetadataBase, 'id' | 'participants'> | null
    /** The chat's ledger as it stands, when the caller holds it. */
    ledger?: DisguiseLedger
  },
): Promise<ApplyDisguiseSelectionsResult> {
  const before = opts.ledger ?? (await loadDisguiseLedger(chat.id))
  const rows: ChatDisguiseTimelineRow[] = [...before.rows]
  const recorded = new Map<string, ChatDisguiseTimelineRow>()
  const now = new Date().toISOString()

  for (const seat of seats) {
    const { participant, selection } = seat
    try {
      const current = buildDisguiseLedger(rows).currentWearing(participant.id)
      let snapshot: DisguiseSnapshot | null = null
      if (selection.mode === 'none') {
        // A returning seat the operator sent back as themself.
        if (!current) continue
      } else if (selection.mode === 'previous_chat') {
        if (current) continue // a returning seat returns as it left
        snapshot = (await sourceWearingFor(opts.sourceChat, seat.characterId))?.snapshot ?? null
        if (!snapshot) continue
      } else {
        if (!selection.disguise) continue
        const found = await lookupDisguiseRef(selection.disguise, repos, chat.userId)
        if (found.status !== 'ok' || found.record.archivedAt) {
          logger.warn('[Disguises] An arriving seat\'s disguise could not be found; it arrives as itself', {
            context: CONTEXT, chatId: chat.id, participantId: participant.id, status: found.status,
          })
          continue
        }
        const pool = await loadDisguisePool(seat.characterId, { projectId: chat.projectId ?? null })
        if (!pool.disguises.some(d => d.id === found.record.id && d.mountPointId === found.mountPointId)) {
          logger.warn('[Disguises] An arriving seat\'s disguise is out of its reach; it arrives as itself', {
            context: CONTEXT, chatId: chat.id, participantId: participant.id,
          })
          continue
        }
        snapshot = snapshotDisguise(found.record, { mountPointId: found.mountPointId, path: found.path, bodySha256: found.bodySha256 })
      }

      const index = rows.filter(r => r.participantId === participant.id).reduce((m, r) => Math.max(m, r.entryIndex + 1), 0)
      // A fresh seat at casting is covered from before its first line; a seat
      // with a history (a continuation's) changes from now.
      const effectiveAt = opts.source === 'chat-start' && index === 0 ? DISGUISE_LEDGER_BASELINE_AT : now
      const row: ChatDisguiseTimelineRow = snapshot
        ? {
            id: randomUUID(),
            chatId: chat.id,
            participantId: participant.id,
            characterId: seat.characterId,
            entryIndex: index,
            effectiveAt,
            kind: 'on',
            disguiseId: snapshot.disguiseId,
            disguiseName: snapshot.name,
            snapshot,
            announcement: 'arrival',
            knownTo: selection.inOnIt === 'everyone' ? 'everyone' : [],
            outfitEntryBefore: null,
            sourceMountPointId: snapshot.source?.mountPointId ?? null,
            sourcePath: snapshot.source?.path ?? null,
            hostMessageId: null,
            source: opts.source,
            createdAt: now,
          }
        : {
            id: randomUUID(),
            chatId: chat.id,
            participantId: participant.id,
            characterId: seat.characterId,
            entryIndex: index,
            effectiveAt: now,
            kind: 'off',
            disguiseId: null,
            disguiseName: current?.snapshot.name ?? null,
            snapshot: null,
            announcement: 'none',
            knownTo: [],
            outfitEntryBefore: null,
            sourceMountPointId: null,
            sourcePath: null,
            hostMessageId: null,
            source: opts.source,
            createdAt: now,
          }
      // The one writer; the row is kept in hand (no read-back).
      await repos.disguiseTimeline.record(row)
      rows.push(row)
      recorded.set(participant.id, row)
      logger.debug('[Disguises] An arriving seat\'s disguise recorded', {
        context: CONTEXT, chatId: chat.id, participantId: participant.id, mode: selection.mode, kind: row.kind,
      })
    } catch (error) {
      logger.warn('[Disguises] Could not apply an arriving seat\'s disguise; it arrives as itself', {
        context: CONTEXT, chatId: chat.id, participantId: participant.id, error: getErrorMessage(error),
      })
    }
  }
  return { ledger: buildDisguiseLedger(rows), recorded }
}
