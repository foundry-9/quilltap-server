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
 * Each disguise is resolved inside the wearer's reach and then put to the
 * same room checks a mid-chat put-on makes (`checkRoomFor`, against the rows
 * recorded so far): two seats cannot arrive in one disguise, and a seat cannot
 * arrive under a name another seat answers to.
 *
 * A seat whose disguise cannot be resolved or is refused by the room arrives as
 * itself, with a `warn`, and the refusal is answered in `refused` for the caller
 * to tell the operator. It throws only when a ledger the caller did not hand in
 * cannot be read, before anything is recorded; the doors hand theirs in, read
 * before the seat was saved. A room that cannot be read refuses nobody.
 *
 * `followUpDisguisedArrivals` is what every door does with the rows recorded:
 * the LLM wearer is told privately, the company that knows (`inOnIt:
 * 'everyone'`) remembers the unmasking, and held mail for the disguise goes out.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Arrivals").
 *
 * @module disguises/arrival
 */

import { randomUUID } from 'node:crypto'
import { logger } from '@/lib/logger'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type { Character } from '@/lib/schemas/types'
import { buildWearerNote, postDisguiseNote, queueRevealMemories } from '@/lib/services/host-notifications/disguise-announcements'
import { releaseHeldMail } from '@/lib/post-office/held-mail'
import {
  DISGUISE_LEDGER_BASELINE_AT,
  type ChatDisguiseTimelineRow,
  type DisguiseLedgerSource,
} from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSelection, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { buildDisguiseLedger, disguiseLedgerRow, nextEntryIndex, type DisguiseLedger } from './ledger'
import { loadDisguiseLedger } from './ledger-loader'
import { checkRoomFor, resolveDisguiseInReach, WearRefusal } from './wear-room'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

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
  /** Seats whose disguise the room refused (they arrive as themselves): participant → the reason. */
  refused: Map<string, string>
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
  chat: Pick<ChatMetadataBase, 'id' | 'participants' | 'projectId'>,
  seats: readonly ArrivingDisguiseSeat[],
  opts: {
    source: DisguiseLedgerSource
    sourceChat?: Pick<ChatMetadataBase, 'id' | 'participants'> | null
    /** The source chat's ledger, when the caller holds it. */
    sourceLedger?: DisguiseLedger
    /** The chat's ledger as it stands, when the caller holds it. */
    ledger?: DisguiseLedger
  },
): Promise<ApplyDisguiseSelectionsResult> {
  const before = opts.ledger ?? (await loadDisguiseLedger(chat.id))
  const rows: ChatDisguiseTimelineRow[] = [...before.rows]
  const recorded = new Map<string, ChatDisguiseTimelineRow>()
  const refused = new Map<string, string>()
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
        snapshot = (await sourceWearingFor(opts.sourceChat, seat.characterId, opts.sourceLedger))?.snapshot ?? null
        if (!snapshot) continue
      } else {
        if (!selection.disguise) continue
        const resolved = await resolveDisguiseInReach({
          repos,
          userId: SINGLE_USER_ID,
          wearer: { id: seat.characterId },
          projectId: chat.projectId ?? null,
          ref: selection.disguise,
        })
        if (!resolved.ok) {
          logger.warn('[Disguises] An arriving seat\'s disguise could not be worn; it arrives as itself', {
            context: CONTEXT, chatId: chat.id, participantId: participant.id, code: resolved.code,
          })
          continue
        }
        snapshot = resolved.snapshot
      }

      if (snapshot) {
        try {
          // The same room a mid-chat put-on answers to, with this door's rows so far.
          await checkRoomFor({ repos, chat, seat: participant, ledger: buildDisguiseLedger(rows) }, snapshot)
        } catch (error) {
          if (error instanceof WearRefusal) {
            logger.warn('[Disguises] The room refused an arriving seat\'s disguise; it arrives as itself', {
              context: CONTEXT, chatId: chat.id, participantId: participant.id, code: error.code,
            })
            refused.set(participant.id, error.message)
            continue
          }
          if (!isUnreadableError(error)) throw error
          // Whether the room minds could not be read. The disguise goes on: a
          // name used twice shows nobody, and the wearer's own name would.
          logger.warn('[Disguises] Could not check the room for an arriving seat\'s disguise; it is worn unchecked', {
            context: CONTEXT, chatId: chat.id, participantId: participant.id, error: getErrorMessage(error),
          })
        }
      }

      const index = nextEntryIndex(rows, participant.id)
      // A fresh seat at casting is covered from before its first line; a seat
      // with a history (a continuation's) changes from now.
      const seatOf = (effectiveAt: string) => ({
        chatId: chat.id, participantId: participant.id, characterId: seat.characterId, source: opts.source, effectiveAt,
      })
      const draft = snapshot
        ? disguiseLedgerRow(seatOf(opts.source === 'chat-start' && index === 0 ? DISGUISE_LEDGER_BASELINE_AT : now), {
            kind: 'on',
            snapshot,
            announcement: 'arrival',
            knownTo: selection.inOnIt === 'everyone' ? 'everyone' : [],
            outfitEntryBefore: null,
          })
        : disguiseLedgerRow(seatOf(now), { kind: 'off', disguiseName: current?.snapshot.name ?? null, announcement: 'none' })
      const row: ChatDisguiseTimelineRow = { ...draft, id: randomUUID(), entryIndex: index, createdAt: now }
      // The one writer; the row is kept in hand (no read-back). The repository
      // answers null on a failed write: the seat then arrives as itself.
      const written = await repos.disguiseTimeline.record(row)
      if (!written) throw new Error('The disguise ledger row was not written')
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
  return { ledger: buildDisguiseLedger(rows), recorded, refused }
}

/**
 * After `applyDisguiseSelections`: for each seat that arrived wearing a
 * disguise, tell an LLM wearer privately; when the company knows who it is,
 * let each other present character seat remember the unmasking; then release
 * the mail held for the disguise. `characterFor` answers a seat's real
 * character when the caller already holds it; otherwise it is read. One
 * seat's failure is a `warn` and never stops the others; never throws.
 */
export async function followUpDisguisedArrivals(
  repos: RepositoryContainer,
  chat: Pick<ChatMetadataBase, 'id' | 'participants' | 'projectId'>,
  recorded: ReadonlyMap<string, ChatDisguiseTimelineRow>,
  characterFor?: (participantId: string) => Character | null | undefined,
): Promise<void> {
  for (const [participantId, row] of recorded) {
    if (row.kind !== 'on' || !row.snapshot) continue
    const participant = chat.participants.find((p) => p.id === participantId)
    if (!participant?.characterId) continue
    try {
      const character = characterFor?.(participantId) ?? (await repos.characters.findByIdRaw(participant.characterId))
      if (!character) continue
      const everyoneKnows = row.knownTo === 'everyone'
      if (participant.controlledBy !== 'user') {
        await postDisguiseNote(chat.id, buildWearerNote({
          change: 'arrival',
          wearerName: character.name,
          disguiseName: row.snapshot.name,
          announcement: 'arrival',
          everyoneKnows,
        }), [participant.id])
      }
      if (everyoneKnows) {
        // Those present learn the truth as the seat arrives, as a reveal's
        // audience does; a seat that joins later is told by the room, not here.
        const learners = chat.participants
          .filter((p) => p.id !== participant.id && p.type === 'CHARACTER' && !!p.characterId && isParticipantPresent(p.status))
          .map((p) => ({ characterId: p.characterId!, controlledBy: p.controlledBy }))
        if (learners.length > 0) {
          await queueRevealMemories({
            chatId: chat.id,
            wearerId: character.id,
            wearerName: character.name,
            disguiseName: row.snapshot.name,
            metAt: row.effectiveAt,
            learners,
          })
        }
      }
      await releaseHeldMail(row.snapshot.disguiseId, character)
      logger.debug('[Disguises] An arriving wearer followed up', {
        context: CONTEXT, chatId: chat.id, participantId, everyoneKnows,
      })
    } catch (error) {
      logger.warn('[Disguises] Could not follow up an arriving wearer', {
        context: CONTEXT, chatId: chat.id, participantId, error: getErrorMessage(error),
      })
    }
  }
}
