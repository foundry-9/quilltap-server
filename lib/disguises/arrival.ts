/**
 * A disguise from a seat's first moment.
 *
 * {@link dressArrivals} works out, **before a seat is saved**, the ledger row it
 * will be saved with: it resolves each arriving seat's selection, takes the
 * snapshot and builds an `on` row with `announcement: 'arrival'` — dated the
 * chat-start baseline (so everything the seat writes is covered) at a chat's
 * casting, and "now" for a join or a merge. It writes nothing. The door hands
 * the row to the save (`ChatsRepository.create`, `addParticipant`,
 * `updateParticipant`), which lands both or neither. It answers the chat's
 * ledger with the new rows **in memory**, so nothing after the save reads the
 * ledger back.
 *
 * The one default rule for every door is `defaultDisguiseMode`
 * (`lib/chat/opening/arrival.ts`).
 *
 * Each disguise is resolved inside the wearer's reach and then put to the
 * same room checks a mid-chat put-on makes (`checkRoomFor`, against the rows
 * built so far): two seats cannot arrive in one disguise, and a seat cannot
 * arrive under a name another seat answers to.
 *
 * **A seat is saved in the disguise chosen or carried for it, or not at all.**
 * One that cannot be found, is refused by the room or cannot be read throws,
 * and the seat is not saved. Asking again works once the cause is gone, and so
 * does asking for the seat as itself (`mode: 'none'`).
 *
 * `followUpDisguisedArrivals` is what every door does once the seat is saved:
 * the LLM wearer is told privately, the company that knows (`inOnIt:
 * 'everyone'`) remembers the unmasking, and held mail for the disguise goes out.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Arrivals").
 *
 * @module disguises/arrival
 */

import { randomUUID } from 'node:crypto'
import { logger } from '@/lib/logger'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { isReadFailure } from '@/lib/database/repository-errors'
import { isDomainError } from '@/lib/domain-error'
import { getErrorMessage, toError } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import { decidingSeatOf } from '@/lib/schemas/participant-seats'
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
import { checkRoomFor, refusalOf, resolveDisguiseInReach, WearRefusal } from './wear-room'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const CONTEXT = 'disguises'

export interface ArrivingDisguiseSeat {
  characterId: string
  /** The seat's id: a returning one's own, or the one a new seat will be saved under. */
  participantId: string
  /** Who arrives, to word a refusal. */
  name?: string
  /** What the operator chose, or the default mode the caller resolved. */
  selection: DisguiseSelection
}

export interface DressedArrivals {
  /** The chat's ledger with every row built here, as it will stand once the seats are saved. */
  ledger: DisguiseLedger
  /** The rows to save the seats with, by participant. */
  rows: Map<string, ChatDisguiseTimelineRow>
}

/** The wearing a character's seat has on now in another chat (a merge's or a continuation's source). */
export async function sourceWearingFor(
  sourceChat: Pick<ChatMetadataBase, 'id' | 'participants'> | null | undefined,
  characterId: string,
  ledger?: DisguiseLedger,
): Promise<{ snapshot: DisguiseSnapshot } | null> {
  if (!sourceChat) return null
  const book = ledger ?? (await loadDisguiseLedger(sourceChat.id))
  const seat = decidingSeatOf(sourceChat.participants, characterId)
  const wearing = seat ? book.currentWearing(seat.id) : null
  if (wearing) return { snapshot: wearing.snapshot }
  return null
}

/** The snapshot a selection puts on, or null when it asks for none or there is none to carry. */
async function snapshotFor(
  repos: RepositoryContainer,
  chat: Pick<ChatMetadataBase, 'projectId'>,
  { characterId, name, selection }: ArrivingDisguiseSeat,
  source: { chat: Pick<ChatMetadataBase, 'id' | 'participants'>; ledger: DisguiseLedger } | null,
): Promise<DisguiseSnapshot | null> {
  if (selection.mode === 'none') return null
  if (selection.mode === 'previous_chat') {
    return source ? (await sourceWearingFor(source.chat, characterId, source.ledger))?.snapshot ?? null : null
  }
  if (!selection.disguise) throw new WearRefusal('DISGUISE_NOT_FOUND', 'No disguise was named.', 400)
  const ref = selection.disguise
  const resolved = await withStrictRepositoryFailures(() => resolveDisguiseInReach({
    repos,
    userId: SINGLE_USER_ID,
    wearer: { id: characterId, name },
    projectId: chat.projectId ?? null,
    ref,
  }))
  if (!resolved.ok) throw refusalOf(resolved)
  return resolved.snapshot
}

/**
 * Build the ledger row each arriving seat is to be saved with. Nothing is
 * written. `chat` may not exist yet.
 *
 * @throws WearRefusal when a disguise cannot be worn, and a read failure when
 *   that cannot be told: no seat may be saved then
 */
export async function dressArrivals(
  repos: RepositoryContainer,
  chat: Pick<ChatMetadataBase, 'id' | 'participants' | 'projectId'>,
  seats: readonly ArrivingDisguiseSeat[],
  opts: {
    source: DisguiseLedgerSource
    /** A merge's source chat and its ledger. */
    from?: { chat: Pick<ChatMetadataBase, 'id' | 'participants'>; ledger: DisguiseLedger } | null
    /** The chat's ledger as it stands. */
    ledger: DisguiseLedger
  },
): Promise<DressedArrivals> {
  const all: ChatDisguiseTimelineRow[] = [...opts.ledger.rows]
  const rows = new Map<string, ChatDisguiseTimelineRow>()
  const now = new Date().toISOString()

  for (const seat of seats) {
    const { participantId, characterId, selection } = seat
    const current = buildDisguiseLedger(all).currentWearing(participantId)
    if (selection.mode === 'previous_chat' && current) continue // a returning seat returns as it left
    try {
      const snapshot = await snapshotFor(repos, chat, seat, opts.from ?? null)
      if (!snapshot && !(selection.mode === 'none' && current)) continue
      // The same room a mid-chat put-on answers to, with this door's rows so far.
      if (snapshot) await checkRoomFor({ repos, chat, seat: { id: participantId }, ledger: buildDisguiseLedger(all) }, snapshot)

      const index = nextEntryIndex(all, participantId)
      // A fresh seat at casting is covered from before its first line; a seat
      // with a history (a continuation's) changes from now.
      const seatOf = (effectiveAt: string) => ({ chatId: chat.id, participantId, characterId, source: opts.source, effectiveAt })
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
      all.push(row)
      rows.set(participantId, row)
      logger.debug('[Disguises] An arriving seat\'s disguise is ready to be saved with it', {
        context: CONTEXT, chatId: chat.id, participantId, mode: selection.mode, kind: row.kind,
      })
    } catch (error) {
      logger.warn('[Disguises] An arriving seat\'s disguise cannot be worn; the seat is not saved', {
        context: CONTEXT, chatId: chat.id, participantId, mode: selection.mode, error: getErrorMessage(error),
      })
      throw error
    }
  }
  return { ledger: buildDisguiseLedger(all), rows }
}

/**
 * Save a seat, or a chat, with the disguises it arrives in. A failed write
 * saves neither, and is told in a sentence for a person.
 *
 * @throws WearRefusal `RECORD_FAILED`, or the refusal or the failed read `save` threw
 */
export async function saveDressed<T>(chatId: string, save: () => Promise<T>): Promise<T> {
  try {
    return await save()
  } catch (error) {
    if (isDomainError(error) || isReadFailure(error)) throw error
    logger.error('[Disguises] An arrival in disguise could not be saved; the seat is empty', {
      context: CONTEXT, chatId, error: getErrorMessage(error),
    }, toError(error))
    throw new WearRefusal('RECORD_FAILED', 'The disguise would not go on, and so the seat was left empty. Kindly try again.', 500)
  }
}

/**
 * Once the seats are saved with their rows: for each seat that arrived wearing a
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
