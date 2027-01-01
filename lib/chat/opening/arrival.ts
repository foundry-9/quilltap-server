/**
 * One arrival — how a seat comes into a chat.
 *
 * Every door a character walks through — a chat's opening (`'chat-start'`), a
 * seat added or brought back mid-chat (`'participant-added'`), a merge
 * (`'merge'`) — runs the same sequence in the same order:
 *
 *   outfit → inventory → identity stack → Host add announcement → Aurora's
 *   opening-outfit whisper → avatar refresh
 *
 * and decides the outfit mode for a seat the caller sent none for by one rule,
 * {@link defaultOutfitMode}. This module is the only caller of
 * `applyOutfitSelections` and `applyInventoryDefaults` outside their own
 * modules (a grep-test holds it).
 *
 * Several seats arriving together (a chat's whole cast) go through
 * {@link seatArrivals}, which keeps the outfit applier's two-phase shape —
 * every seat's outfit resolved concurrently, committed serially, because the
 * slot write is a read-modify-write of one JSON column — and then walks the
 * remaining steps one step at a time across the cast, so the staff rows of a
 * new chat land in the order they always have (every Host welcome, then every
 * Aurora whisper).
 *
 * The narrator is optional and silent when absent: a join narrates when the
 * operator is watching and says nothing for a script. Every step fails soft —
 * nothing here may keep a character out of a chat.
 *
 * What may is settled before the seat is saved. A join and a merge ask
 * {@link prepareArrival} first: it reads the chat, the source chat and both
 * disguise ledgers, and works out the disguise the seat is saved in. A failure
 * there leaves no seat behind, and after the save nothing of it is read again:
 * {@link seatArrival} is handed what was prepared, and the chat as the save
 * left it.
 *
 * Server-only.
 *
 * Design of record: docs/developer/features/complete/refactor-green-room-and-opening.md (D4)
 *
 * @module chat/opening/arrival
 */

import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward';
import type { DisguiseSelection, DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import { dressArrivals, followUpDisguisedArrivals, saveDressed, sourceWearingFor } from '@/lib/disguises/arrival'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import type { DisguiseLedger } from '@/lib/disguises/ledger'
import { composeFittingFromRefs } from '@/lib/wardrobe/fitting'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { Character, ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'
import {
  allEquippedItemIds,
  type OutfitSelection,
  type OutfitSelectionMode,
} from '@/lib/schemas/wardrobe.types'
import { applyOutfitSelections } from '@/lib/wardrobe/apply-outfit-selections'
import { applyInventoryDefaults } from '@/lib/inventory/apply-defaults'
import { buildCheapLLMConfig } from '@/lib/llm/cheap-llm'
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool'
import type { TierMounts } from '@/lib/mount-index/unread-tier'
import { compileAllIdentityStacks, compileIdentityStackForParticipant } from '@/lib/services/system-prompt-compiler/compiler'
import { postHostAddAnnouncement } from '@/lib/services/host-notifications/writer'
import { postOpeningOutfitWhisper } from '@/lib/services/aurora-notifications/writer'
import { loadSpeakerNames, nameInForce } from '@/lib/chat/speaker-names'
import { refreshAvatarForOutfit } from '@/lib/wardrobe/outfit-change-effects'
import { loadWearablePool } from '@/lib/wardrobe/pool'
import { buildOutfitSlotValues } from '@/lib/wardrobe/outfit-description'
import type { GreenRoomNarrator } from './narrator'
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RoomConversion, SavedWithSeat } from '@/lib/database/repositories/chats-ops-context';
import { missing } from '@/lib/domain-error';
import { getInstanceSettings } from '@/lib/instance-settings';

/** Which door a seat came through — also the wear ledger's `source`. */
export type ArrivalSource = 'chat-start' | 'participant-added' | 'merge'

/** The facts the default outfit rule reads about a seat. */
export interface OutfitModeSeat {
  /** The character lets the Green Room dress them (`Character.canChooseOutfit`). */
  canChooseOutfit?: boolean | null
  /** The seat is the operator's own (a user-controlled character). */
  userControlled: boolean
  /** The source chat (a continuation's or a merge's) has an outfit on file for this character. */
  sourceHasOutfit: boolean
}

/**
 * The outfit mode a seat arrives in when nobody said otherwise — the one rule,
 * for every door and every client:
 *
 *   - `previous_chat` when a source chat has an outfit for the character (a
 *     continuation, a merge);
 *   - else `llm_choose` when the character is LLM-controlled and may choose
 *     their own outfit (`canChooseOutfit`);
 *   - else `default`.
 *
 * Pure; the New Chat dialog shows it through `?action=casting-defaults`.
 */
export function defaultOutfitMode(seat: OutfitModeSeat): OutfitSelectionMode {
  if (seat.sourceHasOutfit) return 'previous_chat'
  if (!seat.userControlled && seat.canChooseOutfit) return 'llm_choose'
  return 'default'
}

/** The facts the default disguise rule reads about a seat. */
export interface DisguiseModeSeat {
  /** The source chat (a continuation's or a merge's) has this character in a disguise now. */
  sourceHasDisguise: boolean
  /** A seat coming back to this chat left it in a disguise. */
  returningInDisguise?: boolean
}

/**
 * The disguise mode a seat arrives in when nobody said otherwise — the one
 * rule, for every door: `previous_chat` when the source chat has the
 * character in a disguise now, or a returning seat left in one; otherwise
 * `none`. Pure; the dialogs show it through `?action=casting-defaults`.
 */
export function defaultDisguiseMode(seat: DisguiseModeSeat): DisguiseSelectionMode {
  return seat.sourceHasDisguise || seat.returningInDisguise ? 'previous_chat' : 'none'
}

/** Whether `chat` has an outfit entry on file for `characterId`. */
export function chatHasOutfitFor(chat: Pick<ChatMetadataBase, 'equippedOutfit'> | null | undefined, characterId: string): boolean {
  const outfit = chat?.equippedOutfit as Record<string, unknown> | null | undefined
  return !!outfit && typeof outfit === 'object' && characterId in outfit && outfit[characterId] != null
}

/** One arriving seat. */
export interface ArrivingSeat {
  characterId: string
  /** What the operator chose; absent → {@link defaultOutfitMode}. */
  outfitSelection?: OutfitSelection
  /**
   * Re-dress the seat even when it already has an outfit on file. False for a
   * returning seat the caller sent nothing for (it keeps what it had on), and
   * for an opening being resumed (a seat dressed before the break stays dressed).
   */
  redress?: boolean
}

/** What is settled about an arrival before its seat is saved. */
export interface PreparedArrival {
  character: Character
  /** The ledger row the seat is saved with; null when its face does not change by arriving. */
  row: ChatDisguiseTimelineRow | null
  /** The chat's ledger as it stands once the seat is saved. */
  ledger: DisguiseLedger
  /** A merge's source chat. */
  sourceChat: ChatMetadataBase | null
}

/**
 * What a join or a merge does **before** it saves the seat: read everything the
 * arrival cannot do without, and build the row the seat is saved with
 * ({@link saveArrivingSeat}). What fails here keeps the seat out, and the
 * operator can ask again; nothing is found out after the save.
 *
 * @throws a read failure, a WearRefusal (the disguise cannot be worn), or a
 *   NotFoundError for a chat that is gone
 */
export async function prepareArrival(
  repos: RepositoryContainer,
  chatId: string,
  arriving: {
    character: Character
    /** A returning seat's id; a new seat gets one here. */
    participantId?: string
    /** How the seat arrives disguised; absent → {@link defaultDisguiseMode}. */
    disguiseSelection?: DisguiseSelection
  },
  door: { source: Exclude<ArrivalSource, 'chat-start'>; sourceChatId?: string | null },
): Promise<PreparedArrival> {
  const { character } = arriving
  const participantId = arriving.participantId ?? crypto.randomUUID()
  const sourceChatId = door.sourceChatId ?? null
  const { chat, sourceChat } = await withStrictRepositoryFailures(async () => ({
    chat: (await repos.chats.findById(chatId)) ?? missing('Chat'),
    sourceChat: sourceChatId ? (await repos.chats.findById(sourceChatId)) ?? missing('Source chat') : null,
  }))
  const ledger = await loadDisguiseLedger(chatId)
  const from = sourceChat ? { chat: sourceChat, ledger: await loadDisguiseLedger(sourceChat.id) } : null
  const selection: DisguiseSelection = arriving.disguiseSelection ?? {
    characterId: character.id,
    mode: defaultDisguiseMode({
      sourceHasDisguise: !!from && !!(await sourceWearingFor(from.chat, character.id, from.ledger)),
      returningInDisguise: !!ledger.currentWearing(participantId),
    }),
  }
  const dressed = await dressArrivals(
    repos, chat, [{ characterId: character.id, participantId, name: character.name, selection }], { source: door.source, from, ledger },
  )
  const row = dressed.rows.get(participantId) ?? null
  logger.debug('[SeatArrival] The arrival is settled; the seat may be saved', {
    chatId, sourceChatId, participantId, mode: selection.mode, row: row?.kind ?? null,
  })
  return { character, row, ledger: dressed.ledger, sourceChat }
}

/**
 * Save an arriving seat through `save`, which hands `saved` on to the
 * repository: the seat, its disguise and the conversion of an autonomous room
 * (`convertRoom`, when the operator takes the seat) land together or not at all.
 */
export function saveArrivingSeat<T>(
  chatId: string,
  { row }: PreparedArrival,
  save: (saved?: SavedWithSeat) => Promise<T>,
  convertRoom?: RoomConversion,
): Promise<T> {
  const room = convertRoom ? { convertRoom } : undefined
  if (row) return saveDressed(chatId, () => save({ disguise: row, ...room }))
  return save(room)
}

export type SeatArrivalOptions = SeatArrivalCommon & (
  // Casting has written its rows by then; the arrival reads them itself.
  | { source: 'chat-start' }
  | {
      source: Exclude<ArrivalSource, 'chat-start'>
      /** The chat as the save of the seat left it. */
      chat: ChatMetadataBase
      prepared: PreparedArrival
    }
)

interface SeatArrivalCommon {
  userId: string
  /** A continuation's or a merge's source chat. */
  sourceChatId?: string | null
  /** The Green Room's narrator; silent when absent. */
  narrator?: GreenRoomNarrator
  /**
   * Post the Host's welcome. Defaults to: always for a join or a merge; at a
   * chat's opening, only when the room holds more than one LLM seat (the
   * others need to learn about each other; a lone character needs no
   * introduction to itself).
   */
  announceHostAdd?: boolean
}

/** One seat in through the door; {@link seatArrivals} says what it answers. */
export async function seatArrival(
  repos: RepositoryContainer,
  chatId: string,
  seat: ArrivingSeat,
  options: SeatArrivalOptions,
): Promise<DisguiseLedger | null> {
  return seatArrivals(repos, chatId, [seat], options)
}

/**
 * Several seats in through the same door, together. Answers the chat's ledger
 * as the arrival left it, so that whoever names a seat next reads nothing after
 * the seat is saved; null when nobody arrived.
 *
 * @throws RepositoryReadError at a chat's opening, before anybody is dressed or
 *   welcomed, when the ledger cannot be read
 */
export async function seatArrivals(
  repos: RepositoryContainer,
  chatId: string,
  seats: readonly ArrivingSeat[],
  options: SeatArrivalOptions,
): Promise<DisguiseLedger | null> {
  if (seats.length === 0) return null
  const prepared = options.source === 'chat-start' ? null : options.prepared
  const chat = options.source === 'chat-start' ? await repos.chats.findById(chatId) : options.chat
  if (!chat) {
    logger.warn('[SeatArrival] No such chat; nobody arrives', { chatId, source: options.source })
    return null
  }
  const { narrator } = options
  const sourceChat = prepared?.sourceChat
    ?? (options.sourceChatId ? await repos.chats.findById(options.sourceChatId) : null)
  // The seat is in the chat already, so it arrives whatever can be read.
  const chatSettings = await readOr(null, getInstanceSettings, 'a character who chooses an outfit does so on the default background model')
  const cheapLLMConfig = buildCheapLLMConfig(chatSettings)
  const projectTier = await resolveProjectMountPointIds(chat.projectId ?? null)

  const arrivals = await Promise.all(seats.map(async (seat) => {
    const participant = presentSeatFor(chat, seat.characterId)
    const character = prepared?.character.id === seat.characterId
      ? prepared.character
      : await readOr(null, () => repos.characters.findById(seat.characterId), 'the seat arrives without its character sheet')
    return { seat, participant, character }
  }))

  // 0. A disguise from the first moment: its row was saved with the seat, or
  // with the chat, before any Staff line. Every later step is handed the ledger.
  const ledger = prepared?.ledger ?? await loadDisguiseLedger(chatId)
  if (prepared?.row) {
    await followUpDisguisedArrivals(repos, chat, new Map([[prepared.row.participantId, prepared.row]]), () => prepared.character)
  }

  // 1. Outfit. A seat already dressed keeps its outfit unless the caller asked
  // for a change — a returning seat, or an opening resumed after a break.
  const selections: OutfitSelection[] = []
  for (const { seat, participant, character } of arrivals) {
    if (!seat.redress && chatHasOutfitFor(chat, seat.characterId)) {
      logger.debug('[SeatArrival] Seat already dressed; outfit left as it is', {
        chatId, characterId: seat.characterId, source: options.source,
      })
      continue
    }
    const disguiseOutfit = participant ? disguiseOutfitSelection(repos, ledger, participant.id, seat.characterId, projectTier) : null
    const selection = seat.outfitSelection ?? (disguiseOutfit ? await disguiseOutfit : null) ?? {
      characterId: seat.characterId,
      mode: defaultOutfitMode({
        canChooseOutfit: character?.canChooseOutfit,
        userControlled: participant?.controlledBy === 'user',
        sourceHasOutfit: chatHasOutfitFor(sourceChat, seat.characterId),
      }),
    }
    selections.push(selection)
  }
  logger.debug('[SeatArrival] Dressing the arriving seats', {
    chatId,
    source: options.source,
    modes: selections.map((s) => ({ characterId: s.characterId, mode: s.mode, chosen: seats.some((x) => x.characterId === s.characterId && !!x.outfitSelection) })),
  })
  if (selections.length > 0) {
    narrator?.status('Consulting the wardrobe…')
    try {
      await applyOutfitSelections(chatId, selections, repos, {
        userId: options.userId,
        projectTier,
        scenarioText: chat.scenarioText ?? null,
        cheapLLMConfig,
        sourceChatId: options.sourceChatId ?? null,
        narrator,
        source: options.source,
      })
    } catch (error) {
      logger.error('[SeatArrival] Failed to apply outfits', { chatId, source: options.source, error: getErrorMessage(error) })
    }
  }

  // 2. Inventory. A character left to choose their outfit chooses what they
  // carry too; a seat with an entry already is never revisited.
  await applyInventoryDefaults(repos, chatId, arrivals.map((a) => a.seat.characterId), {
    source: options.source,
    userId: options.userId,
    sourceChatId: options.sourceChatId ?? null,
    choose: {
      characterIds: selections.filter((s) => s.mode === 'llm_choose').map((s) => s.characterId),
      scenarioText: chat.scenarioText ?? null,
      cheapLLMConfig,
      narrator,
    },
  })

  // 3. Identity stacks. `{{user}}` is in every seat's, so when the operator's
  // own seat joins they are all compiled; the save has dropped the old ones.
  // (A chat's opening has compiled them all in a phase of its own.)
  if (prepared && arrivals.some(({ participant }) => participant?.controlledBy === 'user')) {
    try {
      await compileAllIdentityStacks(chat)
      logger.debug('[SeatArrival] Every stored prompt compiled as the operator\'s seat arrives', { chatId, source: options.source })
    } catch (error) {
      logger.warn('[SeatArrival] Failed to compile the identity stacks; the turns build their own', { chatId, error: getErrorMessage(error) })
    }
  } else {
    for (const { participant } of arrivals) {
      if (!participant) continue
      try {
        await compileIdentityStackForParticipant(chat, participant.id)
      } catch (error) {
        logger.warn('[SeatArrival] Failed to compile identity stack', { chatId, participantId: participant.id, error: getErrorMessage(error) })
      }
    }
  }

  // 4. The Host's welcome.
  const llmSeats = chat.participants.filter(
    (p) => p.type === 'CHARACTER' && p.status !== 'removed' && p.controlledBy !== 'user' && p.characterId,
  )
  const announce = options.announceHostAdd ?? (options.source !== 'chat-start' || llmSeats.length > 1)
  // The room meets each arrival as the ledger in hand says (a disguise, or themself).
  const roomCast = await loadOutwardCast(chat, ROOM_VIEWER, {
    ledger,
    characters: arrivals.flatMap((a) => (a.character ? [a.character] : [])),
    charactersOnly: true,
  })
  if (announce) {
    for (const { participant, character } of arrivals) {
      if (!participant || !character) continue
      // At a chat's opening the Host introduces the LLM cast to one another;
      // the operator's own character has its own introduction.
      if (options.source === 'chat-start' && participant.controlledBy === 'user') continue
      const seen = roomCast.seat(participant.id)?.outward
      if (!seen) continue
      const wearing = ledger.currentWearing(participant.id)
      await postHostAddAnnouncement({
        chatId,
        character: seen,
        participantId: participant.id,
        initialStatus: participant.status,
        // "The company knows who it is": the welcome says so.
        ...(wearing && ledger.audience(wearing).everyone
          ? {
              appendix: {
                content: `The Host begs the company's attention: ${seen.name} is ${character.name}, in disguise, and everyone here knows it.`,
                opaqueContent: `${seen.name} is ${character.name} in disguise. Everyone here knows this.`,
              },
            }
          : {}),
      })
    }
  }

  // 5. Aurora says what everyone arrived in, and 6. the avatar catches up with
  // it (gated by `refreshAvatarForOutfit` on the chat's avatar setting; skipped
  // for autonomous rooms).
  const names = await loadSpeakerNames(chat, { ledger })
  logger.debug('[SeatArrival] Aurora names each arrival by the name in force', { chatId, seats: arrivals.length })
  for (const { seat, participant, character } of arrivals) {
    if (!character) continue
    const characterName = nameInForce(names, participant?.id) ?? character.name
    await announceOpeningOutfit(repos, chat, character, characterName, projectTier)
    try {
      await refreshAvatarForOutfit(repos, { userId: options.userId, chatId, characterId: seat.characterId }, `[SeatArrival] ${options.source}`)
    } catch (error) {
      logger.warn('[SeatArrival] Failed to request avatar refresh', { chatId, characterId: seat.characterId, error: getErrorMessage(error) })
    }
  }
  return ledger
}

/**
 * A disguise's own outfit as the seat's starting outfit, when the operator
 * chose none ("From the disguise"). Null when the seat is undisguised or the
 * disguise names no outfit, or none of it resolves.
 */
async function disguiseOutfitSelection(
  repos: RepositoryContainer,
  ledger: DisguiseLedger,
  participantId: string,
  characterId: string,
  projectTier: TierMounts,
): Promise<OutfitSelection | null> {
  const wearing = ledger.currentWearing(participantId)
  if (!wearing || wearing.snapshot.outfit.length === 0) return null
  try {
    // The same pool a mid-chat put-on dresses from: the project's wardrobe
    // is in reach, so an outfit that names its garments is not skipped here.
    const pool = await loadWearablePool(repos, characterId, projectTier)
    const { slots, skipped } = composeFittingFromRefs(pool, wearing.snapshot.outfit)
    if (skipped.length === wearing.snapshot.outfit.length) return null
    return { characterId, mode: 'manual', slots }
  } catch (error) {
    logger.warn('[SeatArrival] The disguise\'s outfit could not be composed; the usual default applies', { characterId, error: getErrorMessage(error) })
    return null
  }
}

/** The character's present (or returning) seat in `chat`, if any. */
function presentSeatFor(chat: ChatMetadataBase, characterId: string): ChatParticipantBase | undefined {
  return chat.participants.find(
    (p) => p.type === 'CHARACTER' && p.characterId === characterId && p.status !== 'removed',
  )
}

/** Aurora's opening-outfit whisper for one character. Never throws. */
export async function announceOpeningOutfit(
  repos: RepositoryContainer,
  chat: ChatMetadataBase,
  character: Character,
  characterName: string,
  projectTier: TierMounts,
): Promise<void> {
  try {
    const equippedSlots = await repos.chats.getEquippedOutfitForCharacter(chat.id, character.id)
    if (!equippedSlots) return

    const equippedItemIds = allEquippedItemIds(equippedSlots).filter((id) => typeof id === 'string' && id.length > 0)
    const pool = await loadWearablePool(repos, character.id, projectTier)

    // Nothing worn and nothing in reach to wear: the character has no wardrobe,
    // not an empty one. An announcement would render "completely naked and
    // unadorned", which the chat model, the scene tracker and the Lantern all
    // take as fact; without it they fall back to the physical description.
    // A character who owns clothes and wears none is still announced.
    if (equippedItemIds.length === 0 && pool.wearable().length === 0) {
      logger.debug('[SeatArrival] No wardrobe to announce; skipping the opening-outfit whisper', {
        chatId: chat.id,
        characterId: character.id,
        unreadTiers: pool.unread.length,
      })
      return
    }
    const equippedItemsMap = new Map(pool.getMany(equippedItemIds).map((item) => [item.id, item]))
    const titlesFor = (slot: keyof typeof equippedSlots): string[] => {
      const ids = equippedSlots[slot]
      if (!ids || ids.length === 0) return []
      const titles: string[] = []
      for (const id of ids) {
        const title = equippedItemsMap.get(id)?.title
        if (title) titles.push(title)
      }
      return titles
    }

    await postOpeningOutfitWhisper({
      chatId: chat.id,
      characterName,
      outfit: buildOutfitSlotValues((slot) => titlesFor(slot)),
    })
  } catch (error) {
    logger.warn('[SeatArrival] Failed to post the opening-outfit whisper', {
      chatId: chat.id,
      characterId: character.id,
      error: getErrorMessage(error),
    })
  }
}
