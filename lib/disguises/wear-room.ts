/**
 * The room a disguise is worn in: the refusals a wear operation answers, the
 * room it runs in, the shared resolver that finds a disguise inside a
 * wearer's reach and snapshots it (a wear operation and an arrival both go
 * through it), the room-level checks, and the `{{user}}` binding.
 *
 * @module disguises/wear-room
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type { Character } from '@/lib/schemas/character.types'
import type { DisguiseRef, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { foldItemName } from '@/lib/mount-index/item-rules'
import { loadOutwardCast, OPERATOR_VIEWER, ROOM_VIEWER, type UserBinding } from '@/lib/characters/outward'
import type { DisguiseLedger } from './ledger'
import { lookupDisguiseRef } from './location'
import { loadDisguisePool, type DisguisePool } from './pool'
import { snapshotDisguise } from './snapshot'

const CONTEXT = 'disguises'

export type WearRefusalCode =
  | 'CHAT_NOT_FOUND'
  | 'RUN_IN_PROGRESS'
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
export class WearRefusal extends Error {
  constructor(
    readonly code: WearRefusalCode,
    message: string,
    readonly status: 400 | 404 | 409 | 500 = 409,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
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

/** Resolve a ref inside the wearer's reach and snapshot it, or refuse. */
export async function snapshotFromRef(
  room: WearRoom,
  ref: DisguiseRef,
  opts: { pool?: DisguisePool; expectId?: string } = {},
): Promise<DisguiseSnapshot> {
  const resolved = await resolveDisguiseInReach({
    repos: room.repos,
    userId: room.chat.userId,
    wearer: room.wearer,
    projectId: room.chat.projectId ?? null,
    ref,
    ...opts,
  })
  if (!resolved.ok) throw new WearRefusal(resolved.code, resolved.message, REFUSAL_STATUS[resolved.code])
  return resolved.snapshot
}

/**
 * The room-level checks on a disguise about to be worn by `seat`: no other
 * present seat is wearing it (`ALREADY_WORN`); its folded name and aliases
 * collide with nothing a present seat answers to, true or apparent
 * (`NAME_IN_ROOM`). Answers the names it shares with a real character who is
 * not in the room — an impostor, allowed and warned about.
 */
export async function checkRoomFor(room: WearRoom, snapshot: DisguiseSnapshot): Promise<string[]> {
  const { chat, seat, ledger, repos } = room
  for (const other of ledger.currentWearings()) {
    if (other.participantId === seat.id) continue
    const otherSeat = chat.participants.find(p => p.id === other.participantId)
    if (other.disguiseId === snapshot.disguiseId && otherSeat && isParticipantPresent(otherSeat.status)) {
      throw new WearRefusal('ALREADY_WORN', `Someone else in the room is already wearing ${snapshot.name}.`, 409)
    }
  }
  const terms = new Set([snapshot.name, ...snapshot.aliases].map(foldItemName))
  const cast = await loadOutwardCast(chat, OPERATOR_VIEWER, { ledger })
  for (const other of cast.present()) {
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
    for (const c of await repos.characters.findByUserId(chat.userId)) {
      if (seatedIds.has(c.id)) continue
      if ([c.name, ...(c.aliases ?? [])].some(t => terms.has(foldItemName(t)))) impostorOf.push(c.name)
    }
  } catch (error) {
    logger.debug('[Disguises] Could not check the workspace for namesakes', { context: CONTEXT, error: getErrorMessage(error) })
  }
  return impostorOf
}

/** The `{{user}}` binding as the room would know it with this ledger (every seat's character read). */
export async function userBindingWith(room: WearRoom, ledger: DisguiseLedger): Promise<UserBinding | null> {
  const cast = await loadOutwardCast(room.chat, ROOM_VIEWER, { ledger, characters: [room.wearer] })
  return cast.userBinding()
}
