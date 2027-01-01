/**
 * Whom a character means when it hands something over by name.
 *
 * Two seats may go by one name, and a disguise may borrow one that is in the
 * room already. Nothing is given on a guess: a name that fits more than one is
 * refused, and the refusal does not say who they are.
 *
 * @module characters/outward/receiving-seat
 */

import { logger } from '@/lib/logger'
import { readEach } from '@/lib/database/repositories/read-each'
import { isInvalidRowError } from '@/lib/database/repository-errors'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { loadOutwardCast, type OutwardCast, type OutwardCastChat, type OutwardSeat } from './cast'
import type { OutwardSubject } from './outward-of'
import { ROOM_VIEWER, seatViewer } from './types'

/** Who receives: one character, nobody of that name, or more than one. */
export type ReceivingSeat =
  | { kind: 'found'; characterId: string; name: string; archived: boolean }
  | { kind: 'none' }
  | { kind: 'several' }

/**
 * The characters in a room that go by a name, one seat for each: the name
 * alone, never an alias, in any case. `setAside` gives up, one after another,
 * those who are not meant as long as somebody else goes by the name. Pure.
 */
export function matchSeatsByOutwardName(
  cast: Pick<OutwardCast, 'seated'>,
  name: string,
  setAside: ReadonlyArray<(characterId: string) => boolean> = [],
): OutwardSeat[] {
  const wanted = name.trim().toLowerCase()
  const byCharacter = new Map<string, OutwardSeat>()
  for (const seat of cast.seated()) {
    const characterId = seat.participant.characterId
    if (!characterId || byCharacter.has(characterId)) continue
    if (seat.outward.name.trim().toLowerCase() === wanted) byCharacter.set(characterId, seat)
  }
  let matches = [...byCharacter]
  for (const isNotMeant of setAside) {
    const others = matches.filter(([characterId]) => !isNotMeant(characterId))
    if (others.length > 0) matches = others
  }
  return matches.map(([, seat]) => seat)
}

/**
 * The seat that `fromCharacterId` names as the receiver, by the name it goes by
 * as that character knows the room, or by character id. An archived character
 * and the giver are left out when another goes by the name; alone they are
 * found, and the caller says what it makes of them.
 *
 * The rows are read without their vaults, so that a namesake whose vault cannot
 * be read still counts. One whose row is damaged costs only its own seat.
 *
 * @throws RepositoryReadError when the room cannot be read: who is left out of
 *   a failed read may be the namesake
 */
export async function findReceivingSeat(
  repos: Pick<RepositoryContainer, 'characters'>,
  chat: OutwardCastChat,
  fromCharacterId: string,
  to: string,
): Promise<ReceivingSeat> {
  const seated = (chat.participants ?? []).filter((p) => p.characterId && p.status !== 'removed')
  const ids = seated.map((p) => p.characterId as string)
  // An id names the receiver without loading anyone else.
  const byId = ids.find((id) => id.toLowerCase() === to.trim().toLowerCase())
  const { rows, unread } = await readEach(byId ? [byId] : ids, (id) => repos.characters.findByIdRaw(id))
  const failed = unread.find(({ error }) => !isInvalidRowError(error))
  if (failed) throw failed.error

  const characters = new Map<string, OutwardSubject>()
  // The raw row has no vault fields, and only the name is asked for.
  for (const [id, row] of rows) characters.set(id, { aliases: [], ...row })
  const fromSeat = seated.find((p) => p.characterId === fromCharacterId)
  const cast = await loadOutwardCast(chat, fromSeat ? seatViewer(fromSeat.id) : ROOM_VIEWER, { characters, charactersOnly: true })
  const isArchived = (id: string) => !!rows.get(id)?.archivedAt

  const matches = byId
    ? cast.seated().filter((seat) => seat.participant.characterId === byId).slice(0, 1)
    : matchSeatsByOutwardName(cast, to, [isArchived, (id) => id === fromCharacterId])
  logger.debug('Resolved who receives from the giver\'s cast', {
    context: 'characters.outward.receiving-seat',
    chatId: chat.id,
    byId: !!byId,
    viewer: cast.viewer.kind,
    seats: seated.length,
    unread: unread.length,
    matches: matches.length,
  })
  if (matches.length > 1) return { kind: 'several' }
  const characterId = matches[0]?.participant.characterId
  if (!characterId) return { kind: 'none' }
  return { kind: 'found', characterId, name: matches[0].outward.name, archived: isArchived(characterId) }
}

/** What a giver is told when the name it used fits more than one. */
export function severalGoByMessage(name: string): string {
  return `More than one character in this chat goes by "${name.trim()}", so it is not clear who is meant. Nothing was given.`
}
