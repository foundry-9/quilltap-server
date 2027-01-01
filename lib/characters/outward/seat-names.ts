/**
 * The speaking seat's own name handling, through the door.
 *
 * - `anchorName` — the name the seat's `[Name]` prefill carries: the name in
 *   force now, which matches the seat's own lines in history.
 * - `ownTerms` — every name the seat answers to, for stripping a leading
 *   `[Name]` / `Name:` off its reply and for spotting a line addressed to it.
 * - `foreignTerms` — the names the other present seats go by, as this seat
 *   knows them, for cutting a reply where it starts writing someone else's
 *   turn.
 * - `others` — the other present seats one by one, each by its name and the
 *   rest of what it answers to, for telling whose a name is when two seats'
 *   names touch (`lib/chat/name-roster.ts`). Unlike `foreignTerms`, a term
 *   this seat shares with another is kept.
 *
 * @module characters/outward/seat-names
 */

import { logger } from '@/lib/logger'
import { nameInForce, type SpeakerNames } from '@/lib/chat/speaker-name-book'
import { loadOutwardCast, type LoadOutwardCastOptions, type OutwardCast, type OutwardCastChat } from './cast'
import { loadSpeakerNames } from '@/lib/chat/speaker-names'
import { seatViewer } from './types'

export interface SeatNameTerms {
  anchorName: string
  ownTerms: string[]
  foreignTerms: string[]
  others: Array<{ name: string; aliases: string[] }>
}

/**
 * The name terms of one seat, from a cast built for that seat's own view and
 * the chat's names. Null when the seat has no character in the cast.
 */
export function seatNameTerms(
  cast: Pick<OutwardCast, 'seat' | 'present' | 'termsFor'>,
  names: SpeakerNames,
  participantId: string,
): SeatNameTerms | null {
  const own = cast.seat(participantId)
  if (!own) return null
  const anchorName = nameInForce(names, participantId) ?? own.outward.name
  const ownTerms = dedupe(cast.termsFor(participantId))
  const ownSet = new Set(ownTerms)
  const otherTerms = cast
    .present()
    .filter(s => s.participant.id !== participantId)
    .map(s => dedupe(cast.termsFor(s.participant.id)))
  const foreignTerms = dedupe(otherTerms.flat().filter(t => !ownSet.has(t)))
  const others = otherTerms
    .filter(terms => terms.length > 0)
    .map(([name, ...aliases]) => ({ name, aliases }))
  return { anchorName, ownTerms, foreignTerms, others }
}

function dedupe(terms: string[]): string[] {
  return [...new Set(terms.filter(t => t.trim().length > 0))]
}

/**
 * {@link seatNameTerms} read fresh: the seat's own view of the cast and the
 * chat's names. For callers outside a context build (the skip offer, the
 * operator's Skip button). Null when the seat has no character to name.
 *
 * @throws RepositoryReadError when the room cannot be read: the caller falls
 *   back to the character's own name for null
 */
export async function loadSeatNameTerms(
  chat: OutwardCastChat,
  participantId: string,
  opts: LoadOutwardCastOptions = {},
): Promise<SeatNameTerms | null> {
  const [cast, names] = await Promise.all([
    loadOutwardCast(chat, seatViewer(participantId), opts),
    loadSpeakerNames(chat),
  ])
  logger.debug('Read a seat\'s name terms fresh', { context: 'outward-seat-names', chatId: chat.id, participantId })
  return seatNameTerms(cast, names, participantId)
}
