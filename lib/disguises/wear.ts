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
 * Every operation waits for the chat's running turn chain, and any turn that
 * opens meanwhile waits for it (so no reply straddles a change of face),
 * refuses while an autonomous run is running or a turn of one is still being
 * written, and is serialised per chat. Then: validate, snapshot, (announce),
 * record, bind the face, dress or undress, recompile `{{user}}` when the
 * operator's seat changed face, the private notes, the reveal memories, and the
 * held mail.
 *
 * The room, its checks and the resolver are `wear-room.ts`; the outfit and the
 * face `wear-wardrobe.ts`; what follows a change `wear-effects.ts`.
 *
 * Mechanics stay on the real character (rule 3): the seat, its connection,
 * its wardrobe, its vault. Only what others are shown changes.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Wearing").
 *
 * @module disguises/wear
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import type {
  ChatDisguiseTimelineRow,
  DisguiseAnnouncement,
  DisguiseKnownTo,
  DisguiseLedgerEntryInput,
  DisguiseLedgerSource,
} from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseRef, DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { ROOM_FINISHING_MESSAGE, whatKeepsRoomBusy } from '@/lib/chat/room-busy'
import { runRoomChange } from '@/lib/chat/turn-control'
import { runSerialized } from '@/lib/mount-index/item-folder-ops'
import { foldItemName } from '@/lib/mount-index/item-rules'
import { outwardOf, outwardOfDisguise, ROOM_VIEWER } from '@/lib/characters/outward'
import { setChatAvatar } from '@/lib/chat/chat-avatar'
import {
  buildDisguiseRevealContent,
  buildDisguiseSwapContent,
  postHostDisguiseAnnouncement,
  type DisguiseChange,
  type Voicings,
} from '@/lib/services/host-notifications/disguise-announcements'
import { refreshAvatarForAppearance } from '@/lib/wardrobe/outfit-change-effects'
import {
  buildDisguiseLedger,
  disguiseLedgerRow,
  knownToOf,
  nextEntryIndex,
  type DisguiseLedger,
  type DisguiseRowSeat,
  type Wearing,
} from './ledger'
import { loadDisguiseLedger } from './ledger-loader'
import { loadDisguisePool } from './pool'
import { checkRoomFor, knownToInChat, snapshotFromRef, userBindingWith, WearRefusal, type WearRoom } from './wear-room'
import { announceArrivalOutfit, changeBack, currentOutfitEntry, dressThePart, faceBefore } from './wear-wardrobe'
import { afterChange, newlyKnowing, recompileIfOperatorSeat } from './wear-effects'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'

export { WearRefusal, type WearRefusalCode } from './wear-room'

const CONTEXT = 'disguises'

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

/**
 * Wait for the running turn chain, then serialise per chat (the autonomous-room
 * refusal is `loadRoom`'s). The whole operation runs as a turn-control room
 * change (#452): a turn that opens while it is in flight waits for it to
 * finish, so no turn starts between the ledger write and the outfit, avatar
 * and arrival steps and sees the new face over the old clothes. The room
 * change, not the `disguise:` chain, is what the turn path waits on — the
 * room change orders turns and changes by registration, so a change never
 * waits on a turn that is waiting on it (see `runRoomChange`).
 */
async function underChatLock<T>(chatId: string, label: string, fn: () => Promise<T>): Promise<T> {
  logger.debug('[Disguises] Wear operation queued', { context: CONTEXT, chatId, label })
  return runRoomChange(chatId, `disguise:${label}`, () => runSerialized(`disguise:${chatId}`, fn))
}

async function loadRoom(input: WearBase): Promise<WearRoom> {
  const repos = getRepositories()
  const busy = await whatKeepsRoomBusy(input.chatId)
  if (busy === 'running') {
    throw new WearRefusal('RUN_IN_PROGRESS', 'The autonomous room is running; pause it before changing a face.', 409)
  }
  if (busy === 'finishing') throw new WearRefusal('TURN_IN_PROGRESS', ROOM_FINISHING_MESSAGE, 409)
  const chat = await repos.chats.findById(input.chatId)
  if (!chat) throw new WearRefusal('CHAT_NOT_FOUND', 'Chat not found', 404)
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

/** What the ledger will hold once `row` is appended (for building text before the write lands). */
function withRow(ledger: DisguiseLedger, row: DisguiseLedgerEntryInput): DisguiseLedger {
  return buildDisguiseLedger([
    ...ledger.rows,
    {
      ...row,
      id: '00000000-0000-4000-8000-000000000000',
      entryIndex: nextEntryIndex(ledger.rows, row.participantId),
      createdAt: row.effectiveAt,
    },
  ])
}

function knownToFor(room: WearRoom, announce: DisguiseAnnouncement, knownTo: DisguiseKnownTo | undefined): DisguiseKnownTo {
  if (announce === 'reveal') return 'everyone'
  return knownToInChat(room.chat, room.seat.id, knownTo ?? [])
}

async function record(room: WearRoom, row: DisguiseLedgerEntryInput): Promise<ChatDisguiseTimelineRow> {
  const written = await room.repos.disguiseTimeline.record(row)
  if (!written) throw new WearRefusal('RECORD_FAILED', 'The change could not be recorded.', 500)
  return written
}

/**
 * Record a change whose public Host row is already posted. When the ledger
 * write fails the change did not happen, so the announcement is taken back
 * before the refusal goes on up: no phantom "left and joined" stays in the
 * room. A failed take-back is a `warn`; the refusal still stands.
 */
async function recordAnnounced(
  room: WearRoom,
  row: DisguiseLedgerEntryInput,
  hostMessage: { id: string } | null,
): Promise<ChatDisguiseTimelineRow> {
  try {
    return await record(room, { ...row, hostMessageId: hostMessage?.id ?? null })
  } catch (error) {
    if (hostMessage) {
      logger.warn('[Disguises] The ledger write failed; taking back the Host announcement', {
        context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id, hostMessageId: hostMessage.id,
      })
      try {
        await room.repos.chats.deleteMessagesByIds(room.chat.id, [hostMessage.id])
      } catch (deleteError) {
        logger.warn('[Disguises] Could not take back the Host announcement', {
          context: CONTEXT, chatId: room.chat.id, hostMessageId: hostMessage.id, error: String(deleteError),
        })
      }
    }
    throw error
  }
}

/** The changing seat, for a ledger row. */
function seatOf(room: WearRoom, effectiveAt: string, source: DisguiseLedgerSource = 'operator'): DisguiseRowSeat {
  return {
    chatId: room.chat.id,
    participantId: room.seat.id,
    characterId: room.wearer.id,
    source,
    effectiveAt,
  }
}

// ============================================================================
// The operations
// ============================================================================

/** Put a disguise on (or change into it, when the seat already wears one). */
export function putOnDisguise(input: PutOnInput): Promise<WearResult> {
  return underChatLock(input.chatId, 'put-on', async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    return wearNew(room, input, current)
  })
}

/** Change from one disguise to another: one operation, one announcement. */
export function changeDisguise(input: PutOnInput): Promise<WearResult> {
  return underChatLock(input.chatId, 'change', async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    return wearNew(room, input, current)
  })
}

interface WearNewOptions {
  /** The snapshot, when the caller already resolved it (a refresh that became a rename). */
  snapshot?: DisguiseSnapshot
  /** The same disguise under a new name: those in on the wearing already knew. */
  sameDisguise?: boolean
}

async function wearNew(room: WearRoom, input: PutOnInput, current: Wearing | null, opts: WearNewOptions = {}): Promise<WearResult> {
  const announce = input.announce ?? 'swap'
  const snapshot = opts.snapshot ?? (await snapshotFromRef(room, input.disguise))
  const impostorOf = await checkRoomFor(room, snapshot)
  const now = new Date().toISOString()
  const change: DisguiseChange = current ? 'change' : 'put-on'
  // The entry to change back to is the wearer's own clothes, from before any
  // disguise. A change carries the open wearing's entry forward; the entry
  // current now is read only when none is held (a first put-on, or a wearing
  // that dressed nothing) and this disguise dresses the wearer.
  const dressing = snapshot.outfit.length > 0 && input.dress !== false
  const carried = current?.outfitEntryBefore ?? null
  const outfitEntryBefore = carried ?? (dressing ? await currentOutfitEntry(room) : null)
  logger.debug('[Disguises] Chose the outfit entry to change back to', {
    context: CONTEXT,
    chatId: room.chat.id,
    participantId: room.seat.id,
    change,
    dressing,
    carried,
    outfitEntryBefore,
  })

  const draft = disguiseLedgerRow(seatOf(room, now), {
    kind: 'on',
    snapshot,
    announcement: announce,
    knownTo: knownToFor(room, announce, input.knownTo),
    outfitEntryBefore,
  })
  const ledgerAfter = withRow(room.ledger, draft)
  const wearingAfter = ledgerAfter.currentWearing(room.seat.id)!

  // The public row, built from names as they stand on each side of the change.
  const binding = await userBindingWith(room, ledgerAfter)
  const userName = binding?.name ?? null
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

  const row = await recordAnnounced(room, { ...draft, effectiveAt: new Date().toISOString() }, hostMessage)

  // A face at once: the disguise's portrait, or the mask placeholder.
  await setChatAvatar(room.repos, { chatId: room.chat.id, characterId: room.wearer.id, imageId: snapshot.portraitImageId, source: 'disguise' })

  // Dress the part (Aurora speaks only when the room watched).
  const outfitSkipped = input.dress === false ? [] : await dressThePart(room, snapshot, announce === 'reveal' ? 'change' : 'none')
  // After "left and joined", Aurora describes what the newcomer arrived in.
  if (announce === 'swap') await announceArrivalOutfit(room, snapshot.name)
  // Then a redraw, queued for the next turn.
  await refreshAvatarForAppearance(room.repos, { userId: SINGLE_USER_ID, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] put-on')

  const mailReleased = await afterChange(room, {
    change,
    ledgerAfter,
    wearing: wearingAfter,
    previous: current,
    announcement: announce,
    newlyKnowing: newlyKnowing(room, room.ledger, ledgerAfter, opts.sameDisguise ? current : null, wearingAfter),
    operatorPlays: room.seat.controlledBy === 'user',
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
  return underChatLock(input.chatId, 'take-off', async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const announce = input.announce ?? 'swap'

    const draft = disguiseLedgerRow(seatOf(room, new Date().toISOString()), {
      kind: 'off',
      disguiseName: current.snapshot.name,
      announcement: announce,
    })
    const ledgerAfter = withRow(room.ledger, draft)
    const closed = ledgerAfter.wearingsOf(room.seat.id).find(w => w.from === current.from) ?? current

    const binding = await userBindingWith(room, ledgerAfter)
    const userName = binding?.name ?? null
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
    const row = await recordAnnounced(room, { ...draft, effectiveAt: new Date().toISOString() }, hostMessage)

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
    await refreshAvatarForAppearance(room.repos, { userId: SINGLE_USER_ID, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] take-off')

    // A reveal on the way out lets everyone in on the wearing that just closed.
    const learners = announce === 'reveal' ? newlyKnowing(room, room.ledger, ledgerAfter, current, closed) : []
    await afterChange(room, {
      change: 'take-off',
      ledgerAfter,
      wearing: null,
      previous: closed,
      announcement: announce,
      newlyKnowing: learners,
      operatorPlays: room.seat.controlledBy === 'user',
    })

    logger.info('[Disguises] A disguise came off', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id, disguiseId: current.disguiseId, announce })
    return { row, hostMessageId: hostMessage?.id ?? null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}

/**
 * Re-read the open wearing's file into a `refresh` row; nothing is announced.
 * The file is found by the disguise's id in the wearer's reach (its own store
 * first), so a rename or a move is followed; the stored path is the fallback
 * only when the id is out of reach. When the name changed, it is a change in
 * effect (announced as asked, default not a word) and those in on the wearing
 * stay in on it.
 */
export function refreshDisguise(input: WearBase & { announce?: Exclude<DisguiseAnnouncement, 'arrival'> }): Promise<WearResult> {
  return underChatLock(input.chatId, 'refresh', async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const source = current.snapshot.source
    if (!source) throw new WearRefusal('NO_SOURCE', 'This disguise has no file to refresh from.', 409)
    const pool = await loadDisguisePool(room.wearer.id, { projectId: room.chat.projectId ?? null })
    const sameId = pool.disguises.filter(d => d.id === current.disguiseId)
    const entry = sameId.find(d => d.mountPointId === source.mountPointId) ?? sameId[0]
    const ref = entry ? { mountPointId: entry.mountPointId, path: entry.path } : { mountPointId: source.mountPointId, path: source.path }
    logger.debug('[Disguises] Refreshing a disguise from its file', {
      context: CONTEXT,
      chatId: room.chat.id,
      disguiseId: current.disguiseId,
      foundById: !!entry,
      moved: ref.mountPointId !== source.mountPointId || ref.path !== source.path,
    })
    const snapshot = await snapshotFromRef(room, ref, { pool, expectId: current.disguiseId })
    if (foldItemName(snapshot.name) !== foldItemName(current.snapshot.name)) {
      return wearNew(
        room,
        {
          ...input,
          disguise: ref,
          announce: input.announce ?? 'none',
          knownTo: knownToOf(room.ledger.audience(current)),
          dress: false,
        },
        current,
        { snapshot, sameDisguise: true },
      )
    }
    await checkRoomFor(room, snapshot)
    const row = await record(room, disguiseLedgerRow(seatOf(room, new Date().toISOString()), {
      kind: 'refresh',
      snapshot,
      announcement: 'none',
      knownTo: [],
      outfitEntryBefore: current.outfitEntryBefore,
    }))
    if (snapshot.portraitImageId !== current.snapshot.portraitImageId) {
      await setChatAvatar(room.repos, { chatId: room.chat.id, characterId: room.wearer.id, imageId: snapshot.portraitImageId, source: 'disguise' })
    }
    await refreshAvatarForAppearance(room.repos, { userId: SINGLE_USER_ID, chatId: room.chat.id, characterId: room.wearer.id }, '[Disguises] refresh')
    await recompileIfOperatorSeat(room, room.seat.controlledBy === 'user')
    logger.info('[Disguises] A disguise was refreshed from its file', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id })
    return { row, hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}

/** Let more seats in on the open wearing; the Host whispers to each. */
export function setDisguiseAudience(input: SetAudienceInput): Promise<WearResult> {
  return underChatLock(input.chatId, 'audience', async () => {
    const room = await loadRoom(input)
    const current = room.ledger.currentWearing(room.seat.id)
    if (!current) throw new WearRefusal('NOT_DISGUISED', `${room.wearer.name} is not wearing a disguise.`, 409)
    const draft = disguiseLedgerRow(seatOf(room, new Date().toISOString()), {
      kind: 'audience',
      disguiseId: current.disguiseId,
      disguiseName: current.snapshot.name,
      knownTo: knownToInChat(room.chat, room.seat.id, input.knownTo),
      outfitEntryBefore: current.outfitEntryBefore,
    })
    const ledgerAfter = withRow(room.ledger, draft)
    const wearingAfter = ledgerAfter.currentWearing(room.seat.id)!
    const learners = newlyKnowing(room, room.ledger, ledgerAfter, current, wearingAfter)
    const row = await record(room, draft)
    await afterChange(room, { change: 'audience', ledgerAfter, wearing: wearingAfter, previous: null, announcement: 'none', newlyKnowing: learners })
    logger.info('[Disguises] More seats let in on a disguise', { context: CONTEXT, chatId: room.chat.id, participantId: room.seat.id, learners: learners.length })
    return { row, hostMessageId: null, impostorOf: [], outfitSkipped: [], mailReleased: 0 }
  })
}
