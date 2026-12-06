/**
 * The room as one viewer meets it.
 *
 * `loadOutwardCast` reads every seat's character once and answers, for one
 * viewer, what each seat looks like from outside (`seat`, `present`), who
 * appears to be in the room (`isPresent`), what names a seat answers to
 * (`termsFor`) and who stands behind `{{user}}` / `{{persona}}`
 * (`userBinding`). The participant still carries the real `characterId`, so
 * mechanics — the equipped outfit, the Inventory, turn order — keep running on
 * the truth (the disguise spec's rule 3); only what a party is *shown or told*
 * goes through here.
 *
 * `loadRoomCharacters` is not this: it returns real characters for turn order,
 * talkativeness and tombstones.
 *
 * @module characters/outward/cast
 */

import { logger } from '@/lib/logger'
import type { Character } from '@/lib/schemas/character.types'
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/chat.types'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import { findActiveUserParticipant } from '@/lib/chat/turn-manager/utils'
import { getRepositories } from '@/lib/repositories/factory'
import { outwardOf, type OutwardOfOptions, type OutwardSubject } from './outward-of'
import { outwardOfDisguise } from './disguised'
import type { DisguiseLedger, Wearing } from '@/lib/disguises/ledger'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import type { OutwardCharacter, OutwardViewer } from './types'
import { ROOM_VIEWER } from './types'

const CONTEXT = 'characters.outward.cast'

/** One seat as the viewer sees it, beside the participant that holds the truth. */
export interface OutwardSeat {
  participant: ChatParticipantBase
  outward: OutwardCharacter
  /**
   * The wearing on the seat (now, or at the cast's `at`), when the viewer knows who is under it (the
   * wearer, someone in on it, the operator). Absent for everyone else, and
   * for an undisguised seat.
   */
  knownWearing?: Wearing
}

/** The name and description behind `{{user}}` and `{{persona}}`. */
export interface UserBinding {
  participantId: string
  /** The real character on the seat (mechanics only). */
  characterId: string
  name: string
  description: string
}

export interface OutwardCast {
  readonly chatId: string
  readonly viewer: OutwardViewer
  /** The chat's disguise ledger, as the door read it. */
  readonly ledger: DisguiseLedger
  /** That seat's outward character, or null for a seat with no readable character. */
  seat(participantId: string | null | undefined): OutwardSeat | null
  /** Every present seat (active or silent), in display order. */
  present(): OutwardSeat[]
  /** Every seat that has not been removed (present or stepped away), in display order. */
  seated(): OutwardSeat[]
  /**
   * Whether a character appears to be in the room — on a seat that has not
   * been removed, as this viewer knows it.
   */
  isPresent(candidate: { id: string }): boolean
  /** The names and aliases a seat answers to, for this viewer. */
  termsFor(participantId: string | null | undefined): string[]
  /**
   * The operator's character as every other seat is told of it — the one
   * source of `{{user}}` / `{{persona}}`. Which seat: see {@link UserBindingOptions}.
   */
  userBinding(opts?: UserBindingOptions): UserBinding | null
}

/** The seat the human is speaking as: the "Speaking As" choice and the impersonated seats. */
export interface SpeakingAs {
  activeTypingParticipantId?: string | null
  impersonatingParticipantIds?: readonly string[] | null
}

/**
 * Which seat stands behind `{{user}}`. In order: `participantId` when named;
 * with `speakingAs`, the seat the human is speaking as now
 * ({@link speakingAsSeat}) — the responder's view of who it is talking to this
 * turn; otherwise the first user-controlled character seat in participant
 * order, a present one first — the same for every seat and every turn
 * (identity stacks, Host announcements).
 */
export interface UserBindingOptions {
  participantId?: string | null
  speakingAs?: SpeakingAs
}

/**
 * The seat the human is speaking as: the "Speaking As" seat when it is a
 * present user-driven seat, else the first present user-controlled seat
 * (`findActiveUserParticipant`). Pure.
 */
export function speakingAsSeat(
  participants: ReadonlyArray<ChatParticipantBase> | null | undefined,
  speakingAs: SpeakingAs,
): ChatParticipantBase | null {
  return findActiveUserParticipant(
    [...(participants ?? [])],
    speakingAs.activeTypingParticipantId,
    speakingAs.impersonatingParticipantIds,
  )
}

export interface BuildOutwardCastOptions extends OutwardOfOptions {
  /**
   * The chat's disguise ledger. A caller that has just recorded a wearing it
   * cannot read back (an arrival in the job child) hands it in memory.
   */
  ledger?: DisguiseLedger
  /**
   * The moment the room is seen at: each seat wears what it wore then, under
   * the snapshot in force then (a line carries the face it was spoken under).
   * Missing or unparsable reads as now. Who is in on a wearing is as it stands
   * now: knowledge only grows.
   */
  at?: string | null
}

export interface LoadOutwardCastOptions extends BuildOutwardCastOptions {
  /** Characters the caller already holds (by character id); read for the rest. */
  characters?: ReadonlyMap<string, OutwardSubject> | Iterable<OutwardSubject>
  /**
   * Use exactly `characters` and read no others: a seat whose character is not
   * among them is absent from the cast. For a caller that already holds every
   * character it means to show (the workspace, the scene's own characters).
   */
  charactersOnly?: boolean
}

export type OutwardCastChat = Pick<ChatMetadataBase, 'id' | 'participants'>

function asMap(given: LoadOutwardCastOptions['characters']): Map<string, OutwardSubject> {
  const out = new Map<string, OutwardSubject>()
  if (!given) return out
  if (given instanceof Map) {
    for (const [id, c] of given) if (c) out.set(id, c)
    return out
  }
  for (const c of given as Iterable<OutwardSubject>) if (c?.id) out.set(c.id, c)
  return out
}

function byDisplayOrder(a: ChatParticipantBase, b: ChatParticipantBase): number {
  return (a.displayOrder ?? 0) - (b.displayOrder ?? 0)
}

/**
 * Build a cast from characters already in hand. Pure apart from the logger;
 * seats whose character is missing are simply absent.
 */
export function buildOutwardCast(
  chat: OutwardCastChat,
  viewer: OutwardViewer,
  characters: ReadonlyMap<string, OutwardSubject>,
  opts: BuildOutwardCastOptions & { ledger: DisguiseLedger },
): OutwardCast {
  const ledger = opts.ledger
  const seats = new Map<string, OutwardSeat>()
  // The names and aliases a disguised seat's own character answers to, for a viewer who knows.
  const trueTerms = new Map<string, string[]>()
  for (const participant of chat.participants ?? []) {
    if (participant.type !== 'CHARACTER' || !participant.characterId) continue
    const character = characters.get(participant.characterId)
    const wearing = ledger.wearingAt(participant.id, opts.at)
    const snapshot = wearing ? ledger.snapshotAt(wearing, opts.at) : null
    const ownSeat = viewer.kind === 'seat' && viewer.participantId === participant.id
    if (wearing && snapshot && !ownSeat) {
      // A disguised seat. Everyone but the wearer meets the disguise; those in
      // on it (and the operator) know whose face it hides.
      const knows = ledger.knows(wearing, viewer)
      const controlledBy = participant.controlledBy === 'user' ? 'user' : 'llm'
      seats.set(participant.id, {
        participant,
        outward: outwardOfDisguise(
          snapshot,
          knows ? participant.characterId : null,
          controlledBy,
          knows ? character?.title ?? null : null,
        ),
        ...(knows ? { knownWearing: wearing } : {}),
      })
      if (knows && character) trueTerms.set(participant.id, [character.name, ...(character.aliases ?? [])])
      continue
    }
    if (!character) continue
    seats.set(participant.id, {
      participant,
      outward: outwardOf(character, viewer, opts),
      ...(wearing ? { knownWearing: wearing } : {}),
    })
    // The wearer answers to the worn name as well as their own.
    if (snapshot) trueTerms.set(participant.id, [snapshot.name, ...(snapshot.aliases ?? [])])
  }
  const ordered = [...seats.values()].sort((a, b) => byDisplayOrder(a.participant, b.participant))

  return {
    chatId: chat.id,
    viewer,
    ledger,
    seat: participantId => (participantId ? seats.get(participantId) ?? null : null),
    present: () => ordered.filter(s => isParticipantPresent(s.participant.status)),
    seated: () => ordered.filter(s => s.participant.status !== 'removed'),
    isPresent: candidate =>
      ordered.some(s => s.participant.status !== 'removed' && s.outward.knownCharacterId === candidate.id),
    termsFor: participantId => {
      const s = participantId ? seats.get(participantId) : undefined
      if (!s) return []
      const terms = [s.outward.name, ...s.outward.aliases, ...(trueTerms.get(s.participant.id) ?? [])]
      return [...new Set(terms.filter(t => t.trim().length > 0))]
    },
    userBinding: (bindOpts = {}) => {
      // A seat named, or the seat the human is speaking as; otherwise the
      // first present user-controlled character seat in participant order —
      // a persona whose seat has left or stepped away does not keep `{{user}}`
      // from the one in the room — else the first such seat at all.
      const namedSeatId = bindOpts.participantId
        ?? (bindOpts.speakingAs ? speakingAsSeat(chat.participants, bindOpts.speakingAs)?.id ?? null : undefined)
      if (namedSeatId === null) return null
      const userSeats = namedSeatId
        ? []
        : (chat.participants ?? [])
            .filter(p => p.type === 'CHARACTER' && p.controlledBy === 'user' && p.characterId)
            .map(p => seats.get(p.id))
            .filter((s): s is OutwardSeat => !!s)
      const chosen = namedSeatId
        ? seats.get(namedSeatId)
        : userSeats.find(s => isParticipantPresent(s.participant.status)) ?? userSeats[0]
      if (!chosen?.participant.characterId) return null
      return {
        participantId: chosen.participant.id,
        characterId: chosen.participant.characterId,
        name: chosen.outward.name,
        description: chosen.outward.description ?? '',
      }
    },
  }
}

/**
 * The room as one viewer meets it. Reads every seat's character — removed
 * seats included, since a removed seat can still be named — in one batch,
 * seeded with any the caller holds (or only those, with `charactersOnly`), and
 * the chat's disguise ledger unless one is handed in; the cast carries the
 * ledger it was built on (`cast.ledger`). Never throws: a character that
 * cannot be read costs that seat its place in the cast.
 */
export async function loadOutwardCast(
  chat: OutwardCastChat,
  viewer: OutwardViewer,
  opts: LoadOutwardCastOptions = {},
): Promise<OutwardCast> {
  const characters = asMap(opts.characters)
  const wanted = opts.charactersOnly ? [] : [
    ...new Set(
      (chat.participants ?? [])
        .map(p => p.characterId)
        .filter((id): id is string => !!id && !characters.has(id)),
    ),
  ]
  if (wanted.length > 0) {
    try {
      const rows: Character[] = await getRepositories().characters.findByIds(wanted)
      for (const row of rows) characters.set(row.id, row)
    } catch (error) {
      logger.warn('Could not read the cast; seats without a character are left out', {
        context: CONTEXT,
        chatId: chat.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const ledger = opts.ledger ?? (await loadDisguiseLedger(chat.id))
  logger.debug('Loaded outward cast', {
    context: CONTEXT,
    chatId: chat.id,
    viewer: viewer.kind,
    seats: chat.participants?.length ?? 0,
    characters: characters.size,
    charactersOnly: opts.charactersOnly === true,
    disguised: ledger.currentWearings().length,
    at: opts.at ?? null,
  })
  return buildOutwardCast(chat, viewer, characters, { ...opts, ledger })
}

/**
 * The `{{user}}` / `{{persona}}` binding read fresh: the room's cast and
 * {@link OutwardCast.userBinding}. Every server-side `{{user}}` resolver comes
 * here. Never throws: null when the chat has no seat to bind or the read fails.
 */
export async function loadUserBinding(
  chat: OutwardCastChat,
  opts: UserBindingOptions & LoadOutwardCastOptions = {},
): Promise<UserBinding | null> {
  if (!chat.participants?.length) return null
  try {
    const binding = (await loadOutwardCast(chat, ROOM_VIEWER, opts)).userBinding(opts)
    logger.debug('Resolved the {{user}} binding', {
      context: CONTEXT,
      chatId: chat.id,
      participantId: binding?.participantId ?? null,
      speakingAs: !!opts.speakingAs,
    })
    return binding
  } catch (error) {
    logger.warn('Could not resolve the {{user}} binding; leaving it unbound', {
      context: CONTEXT,
      chatId: chat.id,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
