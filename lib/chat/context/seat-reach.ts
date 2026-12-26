/**
 * What a character may take from a chat to somewhere else: its vault, a later
 * chat's recap, `read_conversation`, `search` and a researched custom tool
 * (#1024).
 *
 * "Include chat history in context" is a rule about what the character may
 * learn of the earlier events, not only about the turns of the chat itself. The
 * turn's own context applies it with `historyCutFor` and `withoutSummaryPastCut`;
 * the readers named above ask here, so that they all answer alike. A new way for
 * a character to read a chat asks here too. Memory extraction asks
 * `summaryReaders` before it shows the running summary as background to the
 * model writing a character's memories (#1092), and cuts the transcript it reads
 * to them with `historyCutOf` (`lib/memory/extraction/window.ts`, #1103), the
 * same rule from a layer below. The cut is `lateJoinCutFor`, which knows that
 * the seats of an imported transcript did not join it late.
 */

import { isEstablishedFact } from '@/lib/chat/established-fact'
import { filterMessagesByHistoryAccess, filterWhisperMessages, lateJoinCutFor } from '@/lib/chat/context/message-attribution'
import { isRunningSummaryRow, summaryReachesPastCut } from '@/lib/chat/context/running-summary'
import { logger } from '@/lib/logger'
import type { ChatEvent, ChatMetadata, MessageEvent } from '@/lib/schemas/types'

/** What of a chat the questions here need. */
export type ReachChat = Pick<ChatMetadata, 'id' | 'participants'>
  & Partial<Pick<ChatMetadata, 'summaryAnchorMessageIds'>>

/**
 * Split the chat's characters by whether they may read its running summary. A
 * character with two seats may when either seat may.
 *
 * `events` is the chat's whole transcript, oldest first. After a fold, pass a
 * `chat` that carries the anchors just written, not the ones it replaced.
 */
export function summaryReaders(
  chat: ReachChat,
  events: ReadonlyArray<ChatEvent>,
): { readers: string[]; withheld: string[] } {
  const readers = new Set<string>()
  const others = new Set<string>()
  for (const seat of chat.participants) {
    if (!seat.characterId) continue
    const cut = lateJoinCutFor(chat, seat, events)
    const withheld = summaryReachesPastCut(events, cut, chat.summaryAnchorMessageIds ?? [])
    ;(withheld ? others : readers).add(seat.characterId)
  }
  const withheld = [...others].filter(id => !readers.has(id))
  if (withheld.length > 0) {
    logger.debug('[SeatReach] The running summary covers turns from before these characters\' history begins', {
      chatId: chat.id,
      withheldCharacterIds: withheld,
      readers: readers.size,
    })
  }
  return { readers: [...readers], withheld }
}

/**
 * The messages of a chat one seat heard, as a test on a message: public ones
 * and the whispers it was party to, from where the chat begins for it, and
 * every established fact. The posted running summary is left out when it covers
 * more than that.
 *
 * `events` is the chat's whole transcript, oldest first; a message that is not
 * in it was not heard. An unknown `seatId` hears only the room.
 */
export function heardBySeat(
  chat: ReachChat,
  seatId: string,
  events: ReadonlyArray<ChatEvent>,
): (message: Pick<MessageEvent, 'id'>) => boolean {
  const messages = events.filter((e): e is MessageEvent => e.type === 'message')
  const seat = chat.participants.find(p => p.id === seatId)
  const cut = seat ? lateJoinCutFor(chat, seat, events) : null
  const summaryWithheld = summaryReachesPastCut(events, cut, chat.summaryAnchorMessageIds ?? [])

  const audible = filterWhisperMessages(messages, seatId)
    .filter(m => !(summaryWithheld && isRunningSummaryRow(m)))
    .map(m => ({ id: m.id, createdAt: m.createdAt, isEstablishedFact: isEstablishedFact(m) }))
  const heard = new Set(filterMessagesByHistoryAccess(audible, cut).map(m => m.id))
  if (cut !== null) {
    logger.debug('[SeatReach] The seat reads the chat from where its history begins', {
      chatId: chat.id,
      participantId: seatId,
      historyCut: cut,
      summaryWithheld,
      heard: heard.size,
      messages: messages.length,
    })
  }
  return message => heard.has(message.id)
}
