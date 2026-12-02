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
 *
 * @module characters/outward/seat-names
 */

import { nameInForce, type SpeakerNames } from '@/lib/chat/speaker-name-book'
import { loadOutwardCast, type LoadOutwardCastOptions, type OutwardCast, type OutwardCastChat } from './cast'
import { loadSpeakerNames } from '@/lib/chat/speaker-names'
import { seatViewer } from './types'

export interface SeatNameTerms {
  anchorName: string
  ownTerms: string[]
  foreignTerms: string[]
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
  const foreignTerms = dedupe(
    cast
      .present()
      .filter(s => s.participant.id !== participantId)
      .flatMap(s => cast.termsFor(s.participant.id))
      .filter(t => !ownSet.has(t)),
  )
  return { anchorName, ownTerms, foreignTerms }
}

function dedupe(terms: string[]): string[] {
  return [...new Set(terms.filter(t => t.trim().length > 0))]
}

/**
 * {@link seatNameTerms} read fresh: the seat's own view of the cast and the
 * chat's names. For callers outside a context build (the skip offer, the
 * operator's Skip button). Never throws; null when the seat cannot be named.
 */
export async function loadSeatNameTerms(
  chat: OutwardCastChat,
  participantId: string,
  opts: LoadOutwardCastOptions = {},
): Promise<SeatNameTerms | null> {
  try {
    const [cast, names] = await Promise.all([
      loadOutwardCast(chat, seatViewer(participantId), opts),
      loadSpeakerNames(chat),
    ])
    return seatNameTerms(cast, names, participantId)
  } catch {
    return null
  }
}
