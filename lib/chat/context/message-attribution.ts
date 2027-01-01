/**
 * Message Attribution
 *
 * Handles multi-character message attribution and history access filtering.
 * Converts messages to the responding character's perspective for context building.
 */

import type { ChatParticipantBase, ParticipantStatus } from '@/lib/schemas/types'
import type { OutwardCast } from '@/lib/characters/outward/cast'
import type { MultiCharacterMessage } from '@/lib/llm/message-formatter'
import { logger } from '@/lib/logger'
import { isParticipantPresent } from '@/lib/schemas/chat.types'
import { isUserDrivenSeat } from '@/lib/chat/turn-manager/utils'
import { nameInForce, type SpeakerNames } from '@/lib/chat/speaker-name-book'
import { isUnmarkedVaultNote } from '@/lib/chat/vault-notes'
import { isUnmarkedPrivateToolRow } from '@/lib/tools/tool-result-audience'

/**
 * Extended message format for multi-character context building
 * Includes participantId for attribution
 */
export interface MessageWithParticipant {
  role: string
  content: string
  id?: string
  thoughtSignature?: string | null
  /** Which participant sent this message (for multi-character attribution) */
  participantId?: string | null
  /** Who a transcript says it is by, where no seat said it: a Staff note, a tool result. */
  speaker?: string
  /** When the message was created (for history access filtering) */
  createdAt?: string
  /** Target participant IDs for whisper messages */
  targetParticipantIds?: string[] | null
  /**
   * An established fact (either kind, see lib/chat/established-fact.ts).
   * Everybody knows one, so the history-access cut keeps it.
   */
  isEstablishedFact?: boolean
  /**
   * Structured payload on Host announcements. For presence transitions both
   * `participantId` and `toStatus` are set; for off-scene-character
   * introductions only `introducedCharacterIds` is set. Presence tracking
   * filters on the first shape and ignores the second.
   */
  hostEvent?: {
    participantId?: string
    toStatus?: ParticipantStatus
    introducedCharacterIds?: string[]
  } | null
}

/**
 * A presence window for a participant: an interval [from, to) during which the
 * participant was 'active' or 'silent' in the chat. `to` is null on the
 * trailing open window (still present right now). Times are ISO strings; lex
 * order matches chronological order so plain string compares work.
 */
export interface PresenceWindow {
  from: string
  to: string | null
}

/** A row that may carry a Host's word on a seat's coming and going. */
interface PresenceRow {
  createdAt?: string | null
  hostEvent?: MessageWithParticipant['hostEvent']
}

/**
 * Where the chat begins for a seat: the moment it joined, or null when it has
 * access to the history and reads everything.
 *
 * A seat that was removed and came back begins at its return, like a newcomer.
 * The seat keeps its row and its `createdAt`, so the return is read from the
 * Host's rows, as presence is everywhere else. With the row of the return
 * missing, the removal stands in for it.
 *
 * `events` is the chat's transcript, oldest first, up to the turn being built,
 * with the Host's rows in it.
 */
export function historyCutFor(
  participant: Pick<ChatParticipantBase, 'id' | 'hasHistoryAccess' | 'createdAt'>,
  events: ReadonlyArray<object>,
): string | null {
  if (participant.hasHistoryAccess) return null
  let cut = participant.createdAt
  let removed = false
  for (const { createdAt, hostEvent } of events as ReadonlyArray<PresenceRow>) {
    if (!createdAt || hostEvent?.participantId !== participant.id || !hostEvent.toStatus) continue
    if (hostEvent.toStatus === 'removed') {
      removed = true
      cut = createdAt
    } else if (removed) {
      removed = false
      cut = createdAt
    }
  }
  if (cut !== participant.createdAt) {
    logger.debug('[MessageAttribution] The seat left and came back; its history begins at its return', {
      participantId: participant.id,
      joinedAt: participant.createdAt,
      cut,
    })
  }
  return cut
}

/**
 * {@link historyCutFor}, asked from outside the chat's own turns (what a seat
 * may take from this chat to somewhere else): null as well for a seat that was
 * in the chat from the start and never came back from a removal.
 *
 * A SillyTavern transcript imported before 5.1 makes the difference. Its seats
 * are all dated at the import, after every line they spoke, and none of them
 * joined late. (Imports since then date the seats by the file.) So the
 * chat's earliest seats are not late joiners, unless the chat is itself a
 * continuation: there a seat's date is set on purpose, and a cast of nothing
 * but late joiners is possible.
 *
 * A seat that has left and not come back keeps the reach of its last stay: the
 * removal would otherwise stand in for a return and hide the stay itself.
 *
 * `events` is the chat's whole transcript, oldest first.
 */
export function lateJoinCutFor(
  chat: { participants: ReadonlyArray<Pick<ChatParticipantBase, 'createdAt'>> },
  seat: Pick<ChatParticipantBase, 'id' | 'hasHistoryAccess' | 'createdAt'> & Partial<Pick<ChatParticipantBase, 'status'>>,
  events: ReadonlyArray<object>,
): string | null {
  const farewell = seat.status === 'removed'
    ? (events as ReadonlyArray<PresenceRow>).findLastIndex(
        ({ hostEvent }) => hostEvent?.participantId === seat.id && hostEvent.toStatus === 'removed')
    : -1
  const cut = historyCutFor(seat, farewell >= 0 ? events.slice(0, farewell) : events)
  if (cut === null || cut !== seat.createdAt) return cut
  const joinedAt = Date.parse(seat.createdAt)
  if (chat.participants.some(p => Date.parse(p.createdAt) < joinedAt)) return cut
  const isContinuation = (events as ReadonlyArray<{ systemSender?: string | null; systemKind?: string | null }>)
    .some(e => e.systemSender === 'host' && e.systemKind === 'continuation-from')
  return isContinuation ? cut : null
}

/**
 * The messages a seat may read: all of them with no cut, else those from the
 * cut ({@link historyCutFor}) on, and every established fact.
 */
export function filterMessagesByHistoryAccess<
  T extends Pick<MessageWithParticipant, 'createdAt' | 'isEstablishedFact'>,
>(
  messages: T[],
  historyCut: string | null
): T[] {
  if (historyCut === null) return messages

  const participantJoinTime = new Date(historyCut).getTime()

  let factsKept = 0
  const filteredMessages = messages.filter(msg => {
    if (msg.isEstablishedFact) {
      // "Everybody knows" beats the join-time cut: a seat that joined after
      // an established fact was posted knows it too.
      if (msg.createdAt && new Date(msg.createdAt).getTime() < participantJoinTime) factsKept++
      return true
    }
    if (!msg.createdAt) {
      // If no createdAt, include the message (shouldn't happen)
      return true
    }
    const msgTime = new Date(msg.createdAt).getTime()
    return msgTime >= participantJoinTime
  })

  if (factsKept > 0) {
    logger.debug('[MessageAttribution] Kept pre-join established facts past the history-access cut', {
      historyCut,
      factsKept,
    })
  }

  return filteredMessages
}

/**
 * Compute the presence windows for a participant by walking Host status
 * announcements (`hostEvent.participantId === participant.id`) in
 * chronological order.
 *
 * Each Host status event marks a transition; an interval is "open" while the
 * participant is `active` or `silent`, and closed by a transition to `absent`
 * or `removed`. The trailing open window — still present right now — has
 * `to: null`.
 *
 * If no Host events exist for the participant (legacy data, or freshly added
 * with nothing else having happened), the participant is assumed to be
 * present from `participant.createdAt` onward (one open window).
 *
 * Callers with `participant.hasHistoryAccess === true` should skip this
 * filter entirely — they see the whole transcript regardless of presence.
 */
export function computePresenceWindowsForParticipant(
  messages: MessageWithParticipant[],
  participant: ChatParticipantBase,
): PresenceWindow[] {
  const events = messages
    .filter(
      m =>
        m.hostEvent &&
        m.hostEvent.participantId === participant.id &&
        m.hostEvent.toStatus !== undefined &&
        m.createdAt,
    )
    .map(m => ({ at: m.createdAt as string, toStatus: m.hostEvent!.toStatus as ParticipantStatus }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))

  const windows: PresenceWindow[] = []
  let openFrom: string | null = null

  if (events.length === 0) {
    return [{ from: participant.createdAt, to: null }]
  }

  for (const event of events) {
    const present = event.toStatus === 'active' || event.toStatus === 'silent'
    if (present) {
      if (openFrom === null) {
        openFrom = event.at
      }
    } else {
      if (openFrom !== null) {
        windows.push({ from: openFrom, to: event.at })
        openFrom = null
      }
    }
  }

  if (openFrom !== null) {
    windows.push({ from: openFrom, to: null })
  }

  return windows
}

/**
 * Filter messages to those that fall inside one of the participant's presence
 * windows. Messages without `createdAt` are dropped (we can't place them).
 *
 * `from` is inclusive, `to` is exclusive — so a message at exactly the moment
 * a participant goes 'absent' is not visible to them. A null `to` means the
 * window is still open.
 */
export function filterMessagesByPresenceWindows(
  messages: MessageWithParticipant[],
  windows: PresenceWindow[],
): MessageWithParticipant[] {
  if (windows.length === 0) {
    return []
  }
  return messages.filter(msg => {
    // Everybody knows an established fact, absent or not.
    if (msg.isEstablishedFact) return true
    if (!msg.createdAt) return false
    const t = msg.createdAt
    return windows.some(w => t >= w.from && (w.to === null || t < w.to))
  })
}

/**
 * Filter whisper messages from context
 * A whisper is only visible to the sender and the target(s)
 * Public messages (no targetParticipantIds) are always visible, except another
 * seat's private tool result that was saved before 5.1 with no targets
 * (`isUnmarkedPrivateToolRow`), and a Librarian's note about a character's vault
 * from then (`isUnmarkedVaultNote`), so pass the stored rows, role, sender, kind
 * and content too.
 */
export function filterWhisperMessages<
  T extends Pick<MessageWithParticipant, 'participantId' | 'targetParticipantIds'>
    & { role?: string | null; content?: string | null; systemSender?: string | null; systemKind?: string | null },
>(
  messages: T[],
  respondingParticipantId: string
): T[] {
  return messages.filter(msg => {
    // Public message - include, unless it is an old private tool result or vault note
    if (!msg.targetParticipantIds || msg.targetParticipantIds.length === 0) {
      if (isUnmarkedVaultNote(msg)) return false
      return msg.participantId === respondingParticipantId || !isUnmarkedPrivateToolRow(msg)
    }
    // Sender can see their own whispers
    if (msg.participantId === respondingParticipantId) {
      return true
    }
    // Target can see whispers directed at them
    if (msg.targetParticipantIds.includes(respondingParticipantId)) {
      return true
    }
    // Not involved - exclude
    return false
  })
}

/**
 * The name a message carries: the name its seat went by when it was written
 * (`nameInForce`). Every seat is named, removed and absent ones included.
 */
export function getParticipantName(
  participantId: string | null | undefined,
  names: SpeakerNames,
  at?: string | null,
): string | undefined {
  return nameInForce(names, participantId, at)
}

/**
 * Attribute messages for multi-character context
 * Converts messages to the responding character's perspective:
 * - Messages from the responding character → role: assistant
 * - Messages from other characters → role: user, with name
 * - Messages from user/character → role: user, with name
 */
export function attributeMessagesForCharacter(
  messages: MessageWithParticipant[],
  respondingParticipantId: string,
  names: SpeakerNames,
): MultiCharacterMessage[] {

  return messages.map(msg => {
    const participantName = getParticipantName(msg.participantId, names, msg.createdAt)

    // Determine role based on who sent the message
    let role: 'user' | 'assistant' = 'user'

    if (msg.participantId === respondingParticipantId) {
      // Message from the responding character → assistant role
      role = 'assistant'
    } else if (msg.role.toUpperCase() === 'ASSISTANT') {
      // Message from another character (was stored as ASSISTANT) → user role
      // The name attribution will distinguish them
      role = 'user'
    } else {
      // USER messages stay as user role
      role = 'user'
    }

    return {
      role,
      content: msg.content,
      id: msg.id,
      name: participantName,
      participantId: msg.participantId || undefined,
      thoughtSignature: msg.thoughtSignature,
    }
  })
}

/**
 * Find the user participant name for message attribution in multi-character mode.
 *
 * Prefers the participant the human is currently "Speaking As"
 * (`activeTypingParticipantId`) so a freshly typed message is labelled with the
 * chosen character's name; falls back to the first active user-controlled
 * CHARACTER participant when no valid selection exists. The name is the one
 * the responding seat knows that seat by (the outward cast).
 */
export function findUserParticipantName(
  allParticipants: ChatParticipantBase[],
  cast: Pick<OutwardCast, 'seat'>,
  activeTypingParticipantId?: string | null,
  impersonatingParticipantIds?: readonly string[] | null
): string | undefined {
  // Prefer the actively-selected speaker, then fall back to the first
  // user-controlled CHARACTER participant. The selected speaker may be a seat
  // the human is impersonating (Bug 44 overlay — `controlledBy` still `'llm'`),
  // so honour the overlay rather than the bare column; otherwise a message typed
  // while "speaking as" a character would fall through to the wrong name.
  const selected = activeTypingParticipantId
    ? allParticipants.find(p =>
        p.id === activeTypingParticipantId &&
        p.type === 'CHARACTER' && isUserDrivenSeat(p, impersonatingParticipantIds) &&
        isParticipantPresent(p.status) && p.characterId
      )
    : undefined
  const userCharacterParticipant = selected ?? allParticipants.find(p =>
    p.type === 'CHARACTER' && p.controlledBy === 'user' && isParticipantPresent(p.status) && p.characterId
  )
  if (userCharacterParticipant?.characterId) {
    const name = cast.seat(userCharacterParticipant.id)?.outward.name
    if (name) {
      return name
    }
  }

  return undefined
}
