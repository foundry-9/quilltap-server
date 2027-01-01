/**
 * The one clean-up a character's reply gets before it is filed: the content
 * blocks flattened, the seat's own leading name tag stripped, and — in a chat
 * with several characters — the reply cut where the model began writing
 * another participant's turn (the anti-hijack safeguard).
 *
 * The turn's finalizer, the swipe regeneration and the Courier's paste all file
 * a reply, so all call this; a re-roll that skipped it stored "[Alice] …" with
 * Bob's invented lines after it, and its memories were extracted from that.
 *
 * @module services/chat-message/reply-speaker-cleanup
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { stripCharacterNamePrefix, truncateAtForeignSpeaker, normalizeContentBlockFormat } from '@/lib/llm/message-formatter'
import type { SeatNameTerms } from '@/lib/characters/outward/seat-names'
import type { Character } from '@/lib/schemas/types'

const logger = createServiceLogger('ReplySpeakerCleanup')

export interface ReplySpeakerCleanupInput {
  /** The reply as it streamed. */
  response: string
  /** The seat's name terms as the seat knows them (`BuiltContext.seatNames`, the outward door). */
  seatNames?: SeatNameTerms | null
  /** The speaking character; its own name and aliases are used outside a cast. */
  character: Pick<Character, 'id' | 'name' | 'aliases'>
  isMultiCharacter: boolean
  /** Every character in the chat; read only when there are no seat names. */
  participantCharacters: ReadonlyMap<string, Pick<Character, 'id' | 'name' | 'aliases'>>
  /** For the log. */
  chatId: string
}

export interface ReplySpeakerCleanupResult {
  /** After `normalizeContentBlockFormat`. */
  normalized: string
  /** After the seat's own leading name tag was stripped. */
  leadingStripped: string
  /** What is filed: `leadingStripped`, cut at a foreign speaker when one began. */
  cleaned: string
  /** The name at which it was cut, as the reply spells it; null when it was not cut. */
  cutAt: string | null
}

export function cleanReplyAsSeat(input: ReplySpeakerCleanupInput): ReplySpeakerCleanupResult {
  const { response, seatNames, character, isMultiCharacter, participantCharacters, chatId } = input

  const normalized = normalizeContentBlockFormat(response)
  // The names this seat answers to and the names the others go by, as the
  // seat knows them (the outward door); the character's own outside a cast.
  const leadingStripped = seatNames
    ? stripCharacterNamePrefix(normalized, seatNames.ownTerms[0], seatNames.ownTerms.slice(1))
    : stripCharacterNamePrefix(normalized, character.name, character.aliases)

  // Anti-hijack safeguard (defense-in-depth with the system-prompt anti-
  // impersonation guidance + multi-char anchor): if the model began writing
  // ANOTHER participant's turn — a line opening with "[Name]" / "Name:" for a
  // known other character — cut the response there so one LLM can never carry
  // another character's lines into the transcript. Model-agnostic, runs for
  // every provider. Only fires in multi-character chats (single-char has no
  // foreign roster). If the very FIRST line is a foreign tag, truncation would
  // empty the message — keep the leading-stripped text instead (and warn) so we
  // never persist an empty bubble or break next-speaker selection.
  const foreignSpeakerNames: string[] = []
  if (isMultiCharacter) {
    if (seatNames) {
      foreignSpeakerNames.push(...seatNames.foreignTerms)
    } else {
      for (const c of participantCharacters.values()) {
        if (c.id === character.id) continue
        if (c.name) foreignSpeakerNames.push(c.name)
        if (Array.isArray(c.aliases)) foreignSpeakerNames.push(...c.aliases)
      }
    }
  }
  let cleaned = leadingStripped
  let cutAt: string | null = null
  if (foreignSpeakerNames.length > 0) {
    const { text: truncated, truncatedAt, speaker } = truncateAtForeignSpeaker(leadingStripped, foreignSpeakerNames)
    if (truncatedAt !== null && truncated.trim().length > 0) {
      cleaned = truncated
      cutAt = speaker
      logger.warn('Truncated response at a foreign speaker tag (anti-hijack)', {
        chatId,
        characterName: character.name,
        truncatedAt,
        removedChars: leadingStripped.length - truncated.length,
      })
    } else if (truncatedAt !== null) {
      logger.warn('Response opened with a foreign speaker tag; left intact to avoid an empty message', {
        chatId,
        characterName: character.name,
      })
    }
  }

  logger.debug('Cleaned reply for its seat', {
    chatId,
    characterName: character.name,
    rawLength: response.length,
    cleanedLength: cleaned.length,
    strippedLeading: normalized.length !== leadingStripped.length,
    truncated: cleaned.length !== leadingStripped.length,
  })

  return { normalized, leadingStripped, cleaned, cutAt }
}
