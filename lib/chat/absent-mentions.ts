/**
 * Absent characters named in a chat, for the Salon's name chips.
 *
 * The Host used to post a card into the conversation the first time an absent
 * workspace character was named. The model now gets that card from the
 * referent ledger's trailing section instead, and the operator gets it from a
 * chip on the name, at its first mention in the chat, with the card in a hover
 * popup. This module answers the chip's two questions — which message first
 * names each absent character, and what their card says — from the same
 * roster (`name-roster.ts`) and the same card fields (`offSceneCardFields`)
 * the model's side uses, so what the operator reads is what the model was told.
 * The roster holds the people in the room as well as the absent ones: a name
 * that is someone's in the room ("Marie Red Cloud") is not an absent
 * character's ("Marie") too.
 *
 * "Absent" is {@link presenceOf}: characters the room cast shows on a seat
 * (not removed) are in the room, and so is an unseated persona wherever the operator speaks without a
 * seat (in an autonomous room nobody speaks as them, so they are absent, bug
 * 172). The context builder's ledger asks the same function.
 */

import { logger } from '@/lib/logger'
import { buildNameRoster, longerTerms, scanNames, type RosterPerson } from '@/lib/chat/name-roster'
import { stripToolArtifacts } from '@/lib/memory/cheap-llm-tasks'
import { offSceneCardFields, type OffSceneCardFields } from '@/lib/services/host-notifications/writer'
import { operatorSpeaksWithoutSeat } from '@/lib/schemas/chat.types'
import { outwardOf, OPERATOR_VIEWER, type OutwardCast, type OutwardSubject } from '@/lib/characters/outward'
import type { Character } from '@/lib/schemas/character.types'
import type { ChatMetadataBase } from '@/lib/schemas/chat.types'

const CONTEXT = 'chat.absent-mentions'

/** One chip: where an absent character is first named, and their card. */
export interface AbsentMention {
  messageId: string
  characterId: string
  /** The name or alias exactly as it first appears in that message. */
  text: string
  /**
   * Longer names on the roster that hold `text` inside them ("Marie Red Cloud"
   * for "Marie"). Where one of them is written, `text` is not being read on
   * its own, so the chip passes over it (`lib/chat/mention-markers.ts`).
   */
  longer?: string[]
  /**
   * The name the character goes by in this room, when they are here in a
   * disguise the room does not see through. For the operator's Concepts Named
   * row only ("present, disguised as P"); never part of the card.
   */
  disguisedAs?: string
  card: OffSceneCardFields
}

/** The characters a mention scan may name. An archived one loses a name to a live namesake. */
export type MentionCandidate = OutwardSubject & { archivedAt?: string | null }

/**
 * Who is in the room. Whoever the room cast shows on a seat that has not been
 * removed (`cast.isPresent`); an unseated persona, matched by name, only where
 * the operator speaks without a seat.
 */
export function presenceOf(input: {
  cast: Pick<OutwardCast, 'isPresent'>
  chatType: ChatMetadataBase['chatType']
  personaName?: string | null
}): (c: Pick<Character, 'id' | 'name'>) => boolean {
  const persona = operatorSpeaksWithoutSeat(input.chatType)
    ? input.personaName?.trim().toLowerCase()
    : undefined
  return c => input.cast.isPresent(c) || (!!persona && c.name.trim().toLowerCase() === persona)
}

/** A line someone actually said: no Staff message, no tool chatter. */
export function spokenText(m: {
  type?: string
  role?: string
  content?: string
  systemSender?: string | null
}): string | null {
  if (m.type !== undefined && m.type !== 'message') return null
  if (m.systemSender || !m.content) return null
  const role = (m.role || '').toUpperCase()
  if (role === 'USER') return m.content
  if (role === 'ASSISTANT') return stripToolArtifacts(m.content) || null
  return null
}

/** Someone on the scan's roster: a workspace character, or a seat the room cannot place. */
interface RosterEntry extends RosterPerson {
  character: MentionCandidate | null
}

/**
 * The first mention of each absent candidate, in message order. Pure: the
 * caller supplies the messages (oldest first), the candidates and presence.
 * With the room's `cast`, a seat the room cannot place (someone in disguise)
 * is on the roster by the names it goes by, as it is on the model's side.
 */
export function findAbsentMentions(input: {
  messages: ReadonlyArray<{ id?: string; type?: string; role?: string; content?: string; systemSender?: string | null }>
  candidates: ReadonlyArray<MentionCandidate>
  isInRoom: (c: MentionCandidate) => boolean
  userCharacterName?: string | null
  cast?: Pick<OutwardCast, 'seated' | 'termsFor'> | null
}): AbsentMention[] {
  const people: RosterEntry[] = input.candidates.map(c => ({
    id: c.id,
    name: c.name,
    aliases: c.aliases,
    inRoom: input.isInRoom(c),
    archived: !!c.archivedAt,
    character: c,
  }))
  for (const seat of input.cast?.seated() ?? []) {
    if (seat.outward.knownCharacterId !== null) continue
    const [name, ...aliases] = input.cast!.termsFor(seat.participant.id)
    if (name) people.push({ id: `seat:${seat.participant.id}`, name, aliases, inRoom: true, character: null })
  }
  // Characters on a seat under a disguise the room cannot place: absent to the
  // room, but the operator is told the face they wear.
  const disguisedAs = new Map<string, string>()
  for (const seat of input.cast?.seated() ?? []) {
    if (seat.outward.knownCharacterId !== null || !seat.participant.characterId) continue
    const worn = seat.outward.name || input.cast!.termsFor(seat.participant.id)[0]
    if (worn && !disguisedAs.has(seat.participant.characterId)) disguisedAs.set(seat.participant.characterId, worn)
  }
  const roster = buildNameRoster(people)
  const pending = new Set(people.filter(p => p.character && !p.inRoom).map(p => p.id))

  const found: AbsentMention[] = []
  for (const m of input.messages) {
    if (pending.size === 0) break
    if (!m.id) continue
    const text = spokenText(m)
    if (!text) continue
    for (const hit of scanNames(text, roster)) {
      // A name two people are tied for is nobody's chip.
      const owner = hit.term.owner
      if (!owner?.character || !pending.has(owner.id)) continue
      pending.delete(owner.id)
      const c = owner.character
      const longer = longerTerms(roster, hit.text).map(t => t.text)
      found.push({
        messageId: m.id,
        characterId: c.id,
        text: hit.text,
        ...(longer.length > 0 ? { longer } : {}),
        ...(disguisedAs.has(c.id) ? { disguisedAs: disguisedAs.get(c.id)! } : {}),
        card: offSceneCardFields({ id: c.id, outward: outwardOf(c, OPERATOR_VIEWER) }, input.userCharacterName),
      })
    }
  }

  logger.debug('[AbsentMentions] Scanned chat for absent characters', {
    context: CONTEXT,
    messages: input.messages.length,
    candidates: input.candidates.length,
    found: found.length,
    disguised: found.filter(f => f.disguisedAs).length,
  })
  return found
}
