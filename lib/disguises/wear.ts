/**
 * Wearing a disguise — the five operations, and the only callers of the
 * ledger's writer at runtime outside an arrival.
 *
 *   - `putOnDisguise` — a seat that wears nothing puts a disguise on (one that
 *     already wears one is changed, never layered).
 *   - `takeOffDisguise` — the open wearing ends.
 *   - `changeDisguise` — one wearing closes and the next opens at the same
 *     instant, with one announcement.
 *   - `refreshDisguise` — the open wearing's snapshot is re-read from its file
 *     and nothing is announced (a renamed file is a change in effect).
 *   - `setDisguiseAudience` — more seats are let in on the open wearing, and
 *     the Host whispers to each.
 *
 * Every operation waits for the chat's running turn chain (so no reply
 * straddles a change of face), refuses while an autonomous run is running,
 * and is serialised per chat. Then: validate, snapshot, (announce), record,
 * bind the face, dress or undress, recompile `{{user}}` when the operator's
 * seat changed face, the private notes, the reveal memories, and the held
 * mail.
 *
 * Mechanics stay on the real character (rule 3): the seat, its connection,
 * its wardrobe, its vault. Only what others are shown changes.
 *
 * Design of record: docs/developer/features/disguises.md ("Wearing").
 *
 * @module disguises/wear
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type { Character } from '@/lib/schemas/character.types'
import type {
  ChatDisguiseTimelineRow,
  DisguiseAnnouncement,
  DisguiseKnownTo,
  DisguiseLedgerSource,
} from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseRef, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { waitForEarlierTurns } from '@/lib/chat/turn-control'
import { runSerialized } from '@/lib/mount-index/item-folder-ops'
import { foldItemName } from '@/lib/mount-index/item-rules'
import { buildOutwardCast, loadOutwardCast, outwardOf, outwardOfDisguise, OPERATOR_VIEWER, ROOM_VIEWER } from '@/lib/characters/outward'
import { setChatAvatar } from '@/lib/chat/chat-avatar'
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler'
import {
  buildDisguiseRevealContent,
  buildDisguiseSwapContent,
  buildLetInNote,
  buildWearerNote,
  postDisguiseNote,
  postHostDisguiseAnnouncement,
  type DisguiseChange,
  type Voicings,
} from '@/lib/services/host-notifications/disguise-announcements'
import { loadWearablePool } from '@/lib/wardrobe/pool'
import { commitFitting, composeFittingFromRefs } from '@/lib/wardrobe/fitting'
import { notifyWardrobeChanged, refreshAvatarForAppearance } from '@/lib/wardrobe/outfit-change-effects'
import { rollbackWardrobe } from '@/lib/wardrobe/history/rollback'
import { operatorWardrobeProvenance } from '@/lib/wardrobe/history/operator-provenance'
import { releaseHeldMail } from '@/lib/post-office/held-mail'
import { buildDisguiseLedger, type DisguiseLedger, type Wearing } from './ledger'
import { loadDisguiseLedger } from './ledger-loader'
import { lookupDisguiseRef } from './location'
import { loadDisguisePool } from './pool'
import { snapshotDisguise } from './snapshot'
import { admitRevealMemories } from './reveal-memories'

const CONTEXT = 'disguises'

// ============================================================================
// Refusals
// ============================================================================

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

// ============================================================================
// Inputs and results
// ============================================================================

export interface WearBase {
  userId: string
  chatId: string
  participantId: string
}

export interface PutOnInput extends WearBase {
  disguise: DisguiseRef
  /** How the room hears of it. Default `swap`. */
  announce?: Exclude<DisguiseAnnouncement, 'arrival'>
  /** Who is in on it, for `swap` and `none` (a reveal is always everyone). */
  knownTo?: DisguiseKnownTo
  /** Put the disguise's outfit on, when it has one. Default true. */
  dress?: boolean
}

export interface TakeOffInput extends WearBase {
  announce?: Exclude<DisguiseAnnouncement, 'arrival'>
  /** Roll the outfit back to before the disguise's went on, when it can. Default true. */
  changeBack?: boolean
}

export interface SetAudienceInput extends WearBase {
  /** Seats to let in, or everyone. */
  knownTo: DisguiseKnownTo
}

export interface WearResult {
  /** The ledger row written. */
  row: ChatDisguiseTimelineRow
  /** The public Host row, if one was posted. */
  hostMessageId: string | null
  /** A real character elsewhere in the instance shares the disguise's name or an alias: an impostor. */
  impostorOf: string[]
  /** Outfit references that could not be resolved in the wearer's wardrobe. */
  outfitSkipped: string[]
  /** Letters released into the wearer's postbox. */
  mailReleased: number
}

// ============================================================================
// Shared machinery
// ============================================================================

interface Room {
  repos: RepositoryContainer
  chat: ChatMetadataBase
  seat: ChatParticipantBase
  wearer: Character
  ledger: DisguiseLedger
}

/** Wait for the running turn chain, refuse a running autonomous room, then serialise per chat. */
async function underChatLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
  await waitForEarlierTurns(chatId)
  return runSerialized(`disguise:${chatId}`, fn)
}

async function loadRoom(input: WearBase): Promise<Room> {
  const repos = getRepositories()
  const chat = await repos.chats.findById(input.chatId)
  if (!chat) throw new WearRefusal('CHAT_NOT_FOUND', 'Chat not found', 404)
  if (chat.chatType === 'autonomous' && chat.runState === 'running') {
    throw new WearRefusal('RUN_IN_PROGRESS', 'The autonomous room is running; pause it before changing a face.', 409)
  }
  const seat = chat.participants.find(p => p.id === input.participantId)
  if (!seat || seat.type !== 'CHARACTER' || !seat.characterId || !isParticipantPresent(seat.status)) {
    throw new WearRefusal('SEAT_NOT_PRESENT', 'That seat is not present in the room.', 400)
  }
  const wearer = await repos.characters.findById(seat.characterId)
  if (!wearer) throw new WearRefusal('SEAT_NOT_PRESENT', 'That seat has no character.', 400)
  if (wearer.archivedAt) throw new WearRefusal('CHARACTER_ARCHIVED', `${wearer.name} is archived.`, 409)
  const ledger = await loadDisguiseLedger(chat.id)
  return { repos, chat, seat, wearer, ledger }
}

/** Resolve a ref inside the wearer's reach and snapshot it. */
async function snapshotFromRef(room: Room, ref: DisguiseRef): Promise<{ snapshot: DisguiseSnapshot; path: string }> {
  const found = await lookupDisguiseRef(ref, room.repos, room.chat.userId)
  if (found.status !== 'ok') {
    throw new WearRefusal('DISGUISE_NOT_FOUND', found.status === 'refused' ? found.reason : 'No disguise at that address.', 404)
  }
  if (found.record.archivedAt) throw new WearRefusal('DISGUISE_ARCHIVED', `${found.record.name} is archived.`, 409)
  const pool = await loadDisguisePool(room.wearer.id, { projectId: room.chat.projectId ?? null })
  const inReach = pool.disguises.some(d => d.id === found.record.id && d.mountPointId === found.mountPointId)
  if (!inReach) {
    throw new WearRefusal('NOT_REACHABLE', `${found.record.name} is not on a shelf ${room.wearer.name} can reach.`, 400)
  }
  const snapshot = snapshotDisguise(found.record, {
    mountPointId: found.mountPointId,
    path: found.path,
    bodySha256: found.bodySha256,
  })
  return { snapshot, path: found.path }
}

/**
 * The room-level checks on a disguise about to be worn by `seat`: no other
 * present seat is wearing it (`ALREADY_WORN`); its folded name and aliases
 * collide with nothing a present seat answers to, true or apparent
 * (`NAME_IN_ROOM`). Answers the names it shares with a real character who is
 * not in the room — an impostor, allowed and warned about.
 */
async function checkRoomFor(room: Room, snapshot: DisguiseSnapshot): Promise<string[]> {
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

/** The `{{user}}` binding name as the room would know it with this ledger. */
function userNameWith(room: Room, ledger: DisguiseLedger): string | null {
  const characters = new Map<string, Character>([[room.wearer.id, room.wearer]])
  return buildOutwardCast(room.chat, ROOM_VIEWER, characters, { ledger }).userBinding()?.name ?? null
}

/** The seat the `{{user}}` binding reads, if any. */
function isOperatorBindingSeat(chat: ChatMetadataBase, participantId: string): boolean {
  const first = chat.participants.find(p => p.type === 'CHARACTER' && p.controlledBy === 'user' && p.characterId)
  return first?.id === participantId
}

/** What the ledger will hold once `row` is appended (for building text before the write lands). */
function withRow(ledger: DisguiseLedger, row: Omit<ChatDisguiseTimelineRow, 'id' | 'createdAt'>): DisguiseLedger {
  return buildDisguiseLedger([
    ...ledger.rows,
    { ...row, id: '00000000-0000-4000-8000-000000000000', createdAt: row.effectiveAt },
  ])
}

function nextIndex(ledger: DisguiseLedger, participantId: string): number {
  const mine = ledger.rows.filter(r => r.participantId === participantId)
  return mine.length === 0 ? 0 : Math.max(...mine.map(r => r.entryIndex)) + 1
}

function knownToFor(announce: DisguiseAnnouncement, knownTo: DisguiseKnownTo | undefined): DisguiseKnownTo {
  if (announce === 'reveal') return 'everyone'
  return knownTo ?? []
}

/** The outfit history entry current now, or null. */
async function currentOutfitEntry(room: Room): Promise<number | null> {
  try {
    const entries = await room.repos.wardrobeHistory.findEntries(room.chat.id, room.wearer.id)
    const current = entries.find(e => e.isCurrent) ?? entries[entries.length - 1]
    return current ? current.entryIndex : null
  } catch {
    return null
  }
}

/** Put the disguise's outfit on as one fitting. Never fatal: unresolved references are reported. */
async function dressThePart(
  room: Room,
  snapshot: DisguiseSnapshot,
  announce: 'change' | 'none',
): Promise<string[]> {
  if (snapshot.outfit.length === 0) return []
  try {
    const pool = await loadWearablePool(room.repos, room.wearer.id, undefined, { chatId: room.chat.id, operator: true })
    const { slots, skipped } = composeFittingFromRefs(pool, snapshot.outfit)
    if (skipped.length === snapshot.outfit.length) return skipped
    const outcome = await commitFitting(room.repos, { chatId: room.chat.id, pool, slots, source: 'ui' })
    if (!outcome.ok) {
      logger.warn('[Disguises] The disguise\'s outfit could not go on', { context: CONTEXT, chatId: room.chat.id, reason: outcome.message })
      return snapshot.outfit
    }
    await notifyWardrobeChanged(
      room.repos,
      {
        userId: room.chat.userId,
        chatId: room.chat.id,
        characterId: room.wearer.id,
        provenance: operatorWardrobeProvenance(room.chat),
      },
      '[Disguises] dress-the-part',
      { announce },
    )
    return skipped
  } catch (error) {
    logger.warn('[Disguises] Dressing the part failed; the disguise stays on', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
    return snapshot.outfit
  }
}

/** Roll the outfit back to before the disguise's went on. Never fatal. */
async function changeBack(room: Room, entryIndex: number, announce: 'change' | 'none'): Promise<void> {
  try {
    const pool = await loadWearablePool(room.repos, room.wearer.id, undefined, { chatId: room.chat.id, operator: true })
    const outcome = await rollbackWardrobe(room.repos, {
      chatId: room.chat.id,
      pool,
      index: entryIndex,
      context: {
        userId: room.chat.userId,
        chatId: room.chat.id,
        characterId: room.wearer.id,
        provenance: operatorWardrobeProvenance(room.chat),
      },
      source: 'ui',
      announce,
    })
    logger.debug('[Disguises] Changed back out of the disguise\'s outfit', { context: CONTEXT, chatId: room.chat.id, ok: outcome.ok })
  } catch (error) {
    logger.warn('[Disguises] Could not change back; the clothes stay on', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
  }
}

/** The face before a wearing went on: the avatar timeline's latest row before `from`. */
async function faceBefore(room: Room, from: string): Promise<string | null> {
  try {
    const rows = await room.repos.avatarTimeline.findByChatId(room.chat.id)
    const before = rows
      .filter(r => r.characterId === room.wearer.id && r.effectiveAt < from && r.source !== 'disguise')
      .sort((a, b) => (a.effectiveAt < b.effectiveAt ? -1 : 1))
    return before.length > 0 ? before[before.length - 1].imageId : null
  } catch {
    return null
  }
}

/** Announce, privately note, recompile, memorise and release: the effects every change shares. */
async function afterChange(room: Room, input: {
  change: DisguiseChange | 'audience'
  ledgerAfter: DisguiseLedger
  wearing: Wearing | null
  previous: Wearing | null
  announcement: DisguiseAnnouncement
  newlyKnowing: ChatParticipantBase[]
}): Promise<number> {
  const { chat, seat, wearer } = room
  // `{{user}}` follows the operator's seat's face: every other seat's stack.
  if (input.change !== 'audience' && isOperatorBindingSeat(chat, seat.id)) {
    try {
      const fresh = (await room.repos.chats.findById(chat.id)) ?? chat
      await compileAllIdentityStacks(fresh)
    } catch (error) {
      logger.warn('[Disguises] Could not recompile identity stacks after a change of face', { context: CONTEXT, chatId: chat.id, error: getErrorMessage(error) })
    }
  }

  // The private notes: the wearer, and each seat newly in on it.
  if (input.change !== 'audience') {
    const note = buildWearerNote({
      change: input.change,
      wearerName: wearer.name,
      disguiseName: input.wearing?.snapshot.name ?? null,
      previousName: input.previous?.snapshot.name ?? null,
      announcement: input.announcement,
    })
    if (seat.controlledBy !== 'user') await postDisguiseNote(chat.id, note, [seat.id])
  }
  if (input.wearing && input.announcement !== 'reveal') {
    const who = input.ledgerAfter.audience(input.wearing)
    for (const knower of input.newlyKnowing) {
      if (knower.controlledBy === 'user') continue
      const knowerName = (await room.repos.characters.findByIdRaw(knower.characterId!).catch(() => null))?.name ?? 'you'
      await postDisguiseNote(chat.id, buildLetInNote({
        knowerName,
        disguiseName: input.wearing.snapshot.name,
        wearerName: wearer.name,
        everyoneKnows: who.everyone,
      }), [knower.id])
    }
  }

  // Those who learn the truth remember it.
  const learnedOf = input.change === 'take-off' || input.change === 'change' ? input.previous : input.wearing
  if (learnedOf && input.newlyKnowing.length > 0) {
    await admitRevealMemories(room.repos, {
      userId: chat.userId,
      chatId: chat.id,
      projectId: chat.projectId ?? null,
      wearerId: wearer.id,
      wearerName: wearer.name,
      disguiseName: learnedOf.snapshot.name,
      metAt: learnedOf.from,
      learners: input.newlyKnowing.map(p => ({ participantId: p.id, characterId: p.characterId!, controlledBy: p.controlledBy })),
    })
  }

  // Letters waiting for the disguise now worn.
  if (input.wearing && (input.change === 'put-on' || input.change === 'change')) {
    return releaseHeldMail(input.wearing.disguiseId, wearer)
  }
  return 0
}

/** Seats that did not know before and do now. */
function newlyKnowing(room: Room, before: DisguiseLedger, after: DisguiseLedger, wearingBefore: Wearing | null, wearingAfter: Wearing | null): ChatParticipantBase[] {
  return room.chat.participants.filter(p => {
    if (p.id === room.seat.id || p.type !== 'CHARACTER' || !isParticipantPresent(p.status)) return false
    const viewer = { kind: 'seat' as const, participantId: p.id }
    const knewBefore = wearingBefore ? before.knows(wearingBefore, viewer) : false
    const knowsAfter = wearingAfter ? after.knows(wearingAfter, viewer) : false
    return knowsAfter && !knewBefore
  })
}

async function record(room: Room, row: Omit<ChatDisguiseTimelineRow, 'id' | 'createdAt' | 'entryIndex'>): Promise<ChatDisguiseTimelineRow> {
  const written = await room.repos.disguiseTimeline.record(row)
  if (!written) throw new WearRefusal('RECORD_FAILED', 'The change could not be recorded.', 500)
  return written
}

function rowBase(room: Room, source: DisguiseLedgerSource = 'operator') {
  return {
    chatId: room.chat.id,
    participantId: room.seat.id,
    characterId: room.wearer.id,
    source,
  }
}

// ============================================================================
// The operations
// ============================================================================

/** Put a disguise on (or change into it, when the seat already wears one). */
export function putOnDisguise(input: PutOnInput): Promise<WearResult> {
  return underChatLock(input.chatId, async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    return wearNew(room, input, current)
  })
}

/** Change from one disguise to another: one operation, one announcement. */
export function changeDisguise(input: PutOnInput): Promise<WearResult> {
  return underChatLock(input.chatId, async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    return wearNew(room, input, current)
  })
}

async function wearNew(room: Room, input: PutOnInput, current: Wearing | null): Promise<WearResult> {
  const announce = input.announce ?? 'swap'
  const { snapshot, path } = await snapshotFromRef(room, input.disguise)
  const impostorOf = await checkRoomFor(room, snapshot)
  const now = new Date().toISOString()
  const change: DisguiseChange = current ? 'change' : 'put-on'
  const outfitEntryBefore = snapshot.outfit.length > 0 && input.dress !== false
    ? await currentOutfitEntry(room)
    : current?.outfitEntryBefore ?? null

  const draft = {
    ...rowBase(room),
    effectiveAt: now,
    kind: 'on' as const,
    disguiseId: snapshot.disguiseId,
    disguiseName: snapshot.name,
    snapshot,
    announcement: announce,
    knownTo: knownToFor(announce, input.knownTo),
    outfitEntryBefore,
    sourceMountPointId: input.disguise.mountPointId,
    sourcePath: path,
  }
  const ledgerAfter = withRow(room.ledger, { ...draft, entryIndex: nextIndex(room.ledger, room.seat.id), hostMessageId: null })
  const wearingAfter = ledgerAfter.currentWearing(room.seat.id)!

  // The public row, built from names as they stand on each side of the change.
  const userName = userNameWith(room, ledgerAfter)
  const arriving = outwardOfDisguise(snapshot, null, room.seat.controlledBy === 'user' ? 'user' : 'llm')
  let voicings: Voicings | null = null
  if (announce === 'swap') {
    voicings = buildDisguiseSwapContent(current?.snapshot.name ?? room.wearer.name, arriving, userName)
  } else if (announce === 'reveal') {
    voicings = buildDisguiseRevealContent({
      change: change === 'change' ? 'change' : 'put-on',
      wearerName: room.wearer.name,
      previousName: current?.snapshot.name ?? null,
      arriving,
      userCharacterName: userName,
    })
  }
  const hostMessage = await postHostDisguiseAnnouncement({ chatId: room.chat.id, announcement: announce, voicings })

  const row = await record(room, { ...draft, effectiveAt: new Date().toISOString(), hostMessageId: hostMessage?.id ?? null })

  // A face at once: the disguise's portrait, or the mask placeholder.
  await setChatAvatar(room.repos, { chatId: room.chat.id, characterId: room.wearer.id, imageId: snapshot.portraitImageId, source: 'disguise' })

  // Dress the part (Aurora speaks only when the room watched).
  const outfitSkipped = input.dress === false ? [] : await dressThePart(room, snapshot, announce === 'reveal' ? 'change' : 'none')
  // After "left and joined", Aurora describes what the newcomer arrived in.
  if (announce === 'swap') await announceArrivalOutfit(room, snapshot.name)
  // Then a redraw, queued for the next turn.
  await refreshAvatarForAppearance(room.repos, { userId: room.chat.userId, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] put-on')

  const mailReleased = await afterChange(room, {
    change,
    ledgerAfter,
    wearing: wearingAfter,
    previous: current,
    announcement: announce,
    newlyKnowing: newlyKnowing(room, room.ledger, ledgerAfter, null, wearingAfter),
  })

  logger.info('[Disguises] A disguise went on', {
    context: CONTEXT,
    chatId: room.chat.id,
    participantId: room.seat.id,
    disguiseId: snapshot.disguiseId,
    change,
    announce,
    impostor: impostorOf.length > 0,
    outfitSkipped: outfitSkipped.length,
    mailReleased,
  })
  return { row, hostMessageId: hostMessage?.id ?? null, impostorOf, outfitSkipped, mailReleased }
}

/** Take the disguise off. */
export function takeOffDisguise(input: TakeOffInput): Promise<WearResult> {
  return underChatLock(input.chatId, async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const announce = input.announce ?? 'swap'

    const draft = {
      ...rowBase(room),
      effectiveAt: new Date().toISOString(),
      kind: 'off' as const,
      disguiseId: null,
      disguiseName: current.snapshot.name,
      snapshot: null,
      announcement: announce,
      knownTo: [] as string[],
      outfitEntryBefore: null,
      sourceMountPointId: null,
      sourcePath: null,
    }
    const ledgerAfter = withRow(room.ledger, { ...draft, entryIndex: nextIndex(room.ledger, room.seat.id), hostMessageId: null })
    const closed = ledgerAfter.wearingsOf(room.seat.id).find(w => w.from === current.from) ?? current

    const userName = userNameWith(room, ledgerAfter)
    const arriving = outwardOf(room.wearer, ROOM_VIEWER)
    let voicings: Voicings | null = null
    if (announce === 'swap') voicings = buildDisguiseSwapContent(current.snapshot.name, arriving, userName)
    else if (announce === 'reveal') {
      voicings = buildDisguiseRevealContent({
        change: 'take-off',
        wearerName: room.wearer.name,
        previousName: current.snapshot.name,
        arriving,
        userCharacterName: userName,
      })
    }
    const hostMessage = await postHostDisguiseAnnouncement({ chatId: room.chat.id, announcement: announce, voicings })
    const row = await record(room, { ...draft, effectiveAt: new Date().toISOString(), hostMessageId: hostMessage?.id ?? null })

    // The face that was in force before the wearing.
    await setChatAvatar(room.repos, {
      chatId: room.chat.id,
      characterId: room.wearer.id,
      imageId: await faceBefore(room, current.from),
      source: 'disguise-removed',
    })

    if (input.changeBack !== false && current.outfitEntryBefore !== null) {
      await changeBack(room, current.outfitEntryBefore, announce === 'reveal' ? 'change' : 'none')
    }
    if (announce === 'swap') await announceArrivalOutfit(room, room.wearer.name)
    await refreshAvatarForAppearance(room.repos, { userId: room.chat.userId, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] take-off')

    // A reveal on the way out lets everyone in on the wearing that just closed.
    const learners = announce === 'reveal' ? newlyKnowing(room, room.ledger, ledgerAfter, current, closed) : []
    await afterChange(room, { change: 'take-off', ledgerAfter, wearing: null, previous: closed, announcement: announce, newlyKnowing: learners })

    logger.info('[Disguises] A disguise came off', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id, disguiseId: current.disguiseId, announce })
    return { row, hostMessageId: hostMessage?.id ?? null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}

/**
 * Re-read the open wearing's file into a `refresh` row; nothing is announced.
 * When the file's name changed, it is a change in effect and goes through
 * `changeDisguise` (announced as asked, default not a word).
 */
export function refreshDisguise(input: WearBase & { announce?: Exclude<DisguiseAnnouncement, 'arrival'> }): Promise<WearResult> {
  return underChatLock(input.chatId, async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const source = current.snapshot.source
    if (!source) throw new WearRefusal('NO_SOURCE', 'This disguise has no file to refresh from.', 409)
    const { snapshot, path } = await snapshotFromRef(room, { mountPointId: source.mountPointId, path: source.path })
    if (foldItemName(snapshot.name) !== foldItemName(current.snapshot.name)) {
      return wearNew(room, { ...input, disguise: { mountPointId: source.mountPointId, path }, announce: input.announce ?? 'none', dress: false }, current)
    }
    await checkRoomFor(room, snapshot)
    const row = await record(room, {
      ...rowBase(room),
      effectiveAt: new Date().toISOString(),
      kind: 'refresh',
      disguiseId: snapshot.disguiseId,
      disguiseName: snapshot.name,
      snapshot,
      announcement: 'none',
      knownTo: [],
      outfitEntryBefore: current.outfitEntryBefore,
      sourceMountPointId: source.mountPointId,
      sourcePath: path,
      hostMessageId: null,
    })
    if (snapshot.portraitImageId !== current.snapshot.portraitImageId) {
      await setChatAvatar(room.repos, { chatId: room.chat.id, characterId: room.wearer.id, imageId: snapshot.portraitImageId, source: 'disguise' })
    }
    await refreshAvatarForAppearance(room.repos, { userId: room.chat.userId, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] refresh')
    if (isOperatorBindingSeat(room.chat, room.seat.id)) {
      const fresh = (await room.repos.chats.findById(room.chat.id)) ?? room.chat
      await compileAllIdentityStacks(fresh).catch(error =>
        logger.warn('[Disguises] Could not recompile after a refresh', { context: CONTEXT, error: getErrorMessage(error) }))
    }
    logger.info('[Disguises] A disguise was refreshed from its file', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id })
    return { row, hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}

/** Let more seats in on the open wearing; the Host whispers to each. */
export function setDisguiseAudience(input: SetAudienceInput): Promise<WearResult> {
  return underChatLock(input.chatId, async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const draft = {
      ...rowBase(room),
      effectiveAt: new Date().toISOString(),
      kind: 'audience' as const,
      disguiseId: current.disguiseId,
      disguiseName: current.snapshot.name,
      snapshot: null,
      announcement: 'none' as const,
      knownTo: input.knownTo,
      outfitEntryBefore: current.outfitEntryBefore,
      sourceMountPointId: null,
      sourcePath: null,
      hostMessageId: null,
    }
    const ledgerAfter = withRow(room.ledger, { ...draft, entryIndex: nextIndex(room.ledger, room.seat.id) })
    const wearingAfter = ledgerAfter.currentWearing(room.seat.id)!
    const learners = newlyKnowing(room, room.ledger, ledgerAfter, current, wearingAfter)
    const row = await record(room, draft)
    await afterChange(room, { change: 'audience', ledgerAfter, wearing: wearingAfter, previous: null, announcement: 'none', newlyKnowing: learners })
    logger.info('[Disguises] More seats let in on a disguise', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id, learners: learners.length })
    return { row, hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}

/** Aurora's opening-outfit line for the newcomer, under the name the room now knows. Never fatal. */
async function announceArrivalOutfit(room: Room, name: string): Promise<void> {
  try {
    const { announceOpeningOutfit } = await import('@/lib/chat/opening/arrival')
    const { resolveProjectMountPointIds } = await import('@/lib/mount-index/reach')
    await announceOpeningOutfit(room.repos, room.chat, room.wearer, name, await resolveProjectMountPointIds(room.chat.projectId ?? null))
  } catch (error) {
    logger.warn('[Disguises] Could not post the newcomer\'s outfit line', { context: CONTEXT, chatId: room.chat.id, error: getErrorMessage(error) })
  }
}

