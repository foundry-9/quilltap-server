/**
 * The room a disguise is worn in: the refusals a wear operation answers, the
 * room it runs in, the shared resolver that finds a disguise inside a
 * wearer's reach and snapshots it (a wear operation and an arrival both go
 * through it), the room-level checks, and the `{{user}}` binding.
 *
 * @module disguises/wear-room
 */

import { logger } from '@/lib/logger'
import { DomainError } from '@/lib/domain-error'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import type { Character } from '@/lib/schemas/character.types'
import type { DisguiseRef, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import type { DisguiseKnownTo } from '@/lib/schemas/chat-disguise-timeline.types'
import { foldItemName } from '@/lib/mount-index/item-rules'
import { loadOutwardCast, OPERATOR_VIEWER, ROOM_VIEWER, type UserBinding } from '@/lib/characters/outward'
import type { DisguiseLedger } from './ledger'
import { lookupDisguiseRef } from './location'
import { loadDisguisePool, type DisguisePool } from './pool'
import { snapshotDisguise } from './snapshot'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

const CONTEXT = 'disguises'

export type WearRefusalCode =
  | 'CHAT_NOT_FOUND'
  | 'RUN_IN_PROGRESS'
  | 'TURN_IN_PROGRESS'
  | 'SEAT_NOT_PRESENT'
  | 'CHARACTER_ARCHIVED'
  | 'DISGUISE_NOT_FOUND'
  | 'NOT_REACHABLE'
  | 'DISGUISE_ARCHIVED'
  | 'ALREADY_WORN'
  | 'NAME_IN_ROOM'
  | 'NOT_DISGUISED'
  | 'NO_SOURCE'
  | 'RECORD_FAILED'

/** A "no" the dialog can word. */
export class WearRefusal extends DomainError {
  constructor(
    readonly code: WearRefusalCode,
    message: string,
    readonly status: 400 | 404 | 409 | 500 = 409,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message, { status, code, details })
    this.name = 'WearRefusal'
  }
}

/** A room a wear operation runs in: the chat, the changing seat, its wearer and the ledger as it stood. */
export interface WearRoom {
  repos: RepositoryContainer
  chat: ChatMetadataBase
  seat: ChatParticipantBase
  wearer: Character
  ledger: DisguiseLedger
}

export type DisguiseInReach =
  | { ok: true; snapshot: DisguiseSnapshot; mountPointId: string; path: string }
  | { ok: false; code: 'DISGUISE_NOT_FOUND' | 'DISGUISE_ARCHIVED' | 'NOT_REACHABLE'; message: string }

/**
 * Find a disguise by its file inside the wearer's reach and snapshot it.
 * Refuses a file that holds no disguise, an archived one, one off every shelf
 * the wearer can reach, and — with `expectId` — a file now holding a different
 * disguise. `pool` is the wearer's pool when the caller already holds it.
 */
export async function resolveDisguiseInReach(input: {
  repos: RepositoryContainer
  userId: string
  /** The wearer; the name words a refusal. */
  wearer: { id: string; name?: string }
  projectId: string | null
  ref: DisguiseRef
  expectId?: string
  pool?: DisguisePool
}): Promise<DisguiseInReach> {
  const { repos, userId, wearer, ref } = input
  const found = await lookupDisguiseRef(ref, repos, userId)
  if (found.status !== 'ok') {
    logger.debug('[Disguises] No disguise at that address', { context: CONTEXT, mountPointId: ref.mountPointId, path: ref.path, status: found.status })
    return { ok: false, code: 'DISGUISE_NOT_FOUND', message: found.status === 'refused' ? found.reason : 'No disguise at that address.' }
  }
  if (input.expectId && found.record.id !== input.expectId) {
    logger.debug('[Disguises] The file now holds a different disguise', { context: CONTEXT, mountPointId: found.mountPointId, path: found.path, expected: input.expectId, found: found.record.id })
    return { ok: false, code: 'DISGUISE_NOT_FOUND', message: 'No disguise at that address.' }
  }
  if (found.record.archivedAt) {
    return { ok: false, code: 'DISGUISE_ARCHIVED', message: `${found.record.name} is archived.` }
  }
  const pool = input.pool ?? (await loadDisguisePool(wearer.id, { projectId: input.projectId }))
  const inReach = pool.disguises.some(d => d.id === found.record.id && d.mountPointId === found.mountPointId)
  if (!inReach) {
    logger.debug('[Disguises] The disguise is off every shelf the wearer can reach', { context: CONTEXT, wearerId: wearer.id, disguiseId: found.record.id })
    // A shelf that could not be read is not a shelf without it.
    if (pool.unread.length > 0) {
      return { ok: false, code: 'NOT_REACHABLE', message: `Some of the shelves could not be read just now, and ${found.record.name} may be on one of them. Kindly try again.` }
    }
    return { ok: false, code: 'NOT_REACHABLE', message: `${found.record.name} is not on a shelf ${wearer.name || 'the wearer'} can reach.` }
  }
  const snapshot = snapshotDisguise(found.record, {
    mountPointId: found.mountPointId,
    path: found.path,
    bodySha256: found.bodySha256,
  })
  return { ok: true, snapshot, mountPointId: found.mountPointId, path: found.path }
}

const REFUSAL_STATUS = { DISGUISE_NOT_FOUND: 404, DISGUISE_ARCHIVED: 409, NOT_REACHABLE: 400 } as const

/** A disguise that is not there or out of reach, as the refusal a person reads. */
export function refusalOf({ code, message }: Extract<DisguiseInReach, { ok: false }>): WearRefusal {
  return new WearRefusal(code, message, REFUSAL_STATUS[code])
}

/** Resolve a ref inside the wearer's reach and snapshot it, or refuse. */
export async function snapshotFromRef(
  room: WearRoom,
  ref: DisguiseRef,
  opts: { pool?: DisguisePool; expectId?: string } = {},
): Promise<DisguiseSnapshot> {
  const resolved = await resolveDisguiseInReach({
    repos: room.repos,
    userId: SINGLE_USER_ID,
    wearer: room.wearer,
    projectId: room.chat.projectId ?? null,
    ref,
    ...opts,
  })
  if (!resolved.ok) throw refusalOf(resolved)
  return resolved.snapshot
}

/**
 * What the room-level checks need in hand: the chat (its seats), the seat
 * about to wear the disguise, and the ledger as it stands (an arrival passes
 * the rows it has recorded so far, in memory). A {@link WearRoom} is one.
 */
export type RoomCheck = Pick<WearRoom, 'repos' | 'ledger'> & {
  seat: Pick<ChatParticipantBase, 'id'>
  chat: Pick<ChatMetadataBase, 'id' | 'participants'>
}

/**
 * The room-level checks on a disguise about to be worn by `seat`, for a
 * mid-chat put-on and an arrival alike: no other seat in the chat is wearing
 * it (`ALREADY_WORN`); its folded name and aliases collide with nothing
 * another seat answers to, true or apparent (`NAME_IN_ROOM`). Every seat not
 * removed counts — a seat that stepped away comes back under the same name.
 * Answers the names it shares with a real character who is not seated — an
 * impostor, allowed and warned about.
 */
export async function checkRoomFor(room: RoomCheck, snapshot: DisguiseSnapshot): Promise<string[]> {
  const { chat, seat, ledger, repos } = room
  const isSeated = (participantId: string) =>
    chat.participants.some(p => p.id === participantId && p.status !== 'removed')
  for (const other of ledger.currentWearings()) {
    if (other.participantId === seat.id) continue
    if (other.disguiseId === snapshot.disguiseId && isSeated(other.participantId)) {
      throw new WearRefusal('ALREADY_WORN', `Someone else in the room is already wearing ${snapshot.name}.`, 409)
    }
  }
  const terms = new Set([snapshot.name, ...snapshot.aliases].map(foldItemName))
  const cast = await loadOutwardCast(chat, OPERATOR_VIEWER, { ledger })
  for (const other of cast.seated()) {
    if (other.participant.id === seat.id) continue
    // True and apparent: the operator's view gives both for a disguised seat.
    const taken = cast.termsFor(other.participant.id).find(t => terms.has(foldItemName(t)))
    if (taken) {
      throw new WearRefusal('NAME_IN_ROOM', `"${taken}" already belongs to someone in the room.`, 409, { name: taken })
    }
  }
  const impostorOf: string[] = []
  try {
    const seatedIds = new Set(chat.participants.filter(p => p.status !== 'removed').map(p => p.characterId))
    for (const c of await repos.characters.findAll()) {
      if (seatedIds.has(c.id)) continue
      if ([c.name, ...(c.aliases ?? [])].some(t => terms.has(foldItemName(t)))) impostorOf.push(c.name)
    }
  } catch (error) {
    logger.debug('[Disguises] Could not check the workspace for namesakes', { context: CONTEXT, error: getErrorMessage(error) })
  }
  return impostorOf
}

/**
 * Who is let in on a wearing, kept to the chat's own seats (not the wearer's,
 * who always knows). A participant id that is not a seat of the chat is
 * dropped, with a `warn`.
 */
export function knownToInChat(
  chat: Pick<ChatMetadataBase, 'id' | 'participants'>,
  wearerSeatId: string,
  knownTo: DisguiseKnownTo,
): DisguiseKnownTo {
  if (knownTo === 'everyone') return knownTo
  const seats = new Set(chat.participants.map(p => p.id))
  const kept = [...new Set(knownTo)].filter(id => id !== wearerSeatId && seats.has(id))
  if (kept.length !== knownTo.length) {
    logger.warn('[Disguises] Dropped names from a disguise\'s audience that are not seats of the chat', {
      context: CONTEXT,
      chatId: chat.id,
      asked: knownTo.length,
      kept: kept.length,
    })
  }
  return kept
}

/** The `{{user}}` binding as the room would know it with this ledger (every seat's character read). */
export async function userBindingWith(room: WearRoom, ledger: DisguiseLedger): Promise<UserBinding | null> {
  const cast = await loadOutwardCast(room.chat, ROOM_VIEWER, { ledger, characters: [room.wearer] })
  return cast.userBinding()
}
