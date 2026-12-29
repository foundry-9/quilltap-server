/**
 * How a stored tool conversation is shown to a model again, for the surfaces
 * that send their transcript whole: the consoles (`./engine.ts`) and the help
 * chat (`lib/services/help-chat/orchestrator.service.ts`).
 *
 * A tool step is stored as an assistant row, with no text when the model only
 * called a tool, and a TOOL row for each result. Neither can be sent as it is
 * stored: a provider refuses an empty message, and most plugins drop a `tool`
 * message that is bound to no call, so the model never sees what it found.
 *
 * @module lib/services/console-engine/replayed-history
 */

import { attributeMessagesForCharacter } from '@/lib/chat/context/message-attribution'
import { isSilentReply } from '@/lib/chat/context/turn-history'
import type { SpeakerNames } from '@/lib/chat/speaker-name-book'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { resolveToolResultVerbatimTurns } from '@/lib/llm/connection-profile-utils'
import { buildNamePrefixedContent } from '@/lib/llm/message-formatter'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { buildConversationMessages } from '@/lib/services/chat-message/context-builder.service'

const logger = createServiceLogger('ReplayedHistory')

/** A stored line as the provider is sent it. */
export interface ReplayedMessage {
  role: 'user' | 'assistant'
  content: string
  /** The stored row it came from. Not for the wire. */
  id?: string
}

/** Whose turn it is, in a chat where several characters answer. */
export interface ReplayingSeat {
  participantId: string
  /** Every seat's names by time (`loadSpeakerNames`). */
  names: SpeakerNames
}

/**
 * The stored rows of a conversation, as messages for a model. Built by the
 * Salon's own `buildConversationMessages`: each stored tool result becomes a
 * `[Tool Result: …]` user message, shortened to a note once it is older than
 * the profile's `toolResultVerbatimTurns`. An assistant row with no text is
 * left out; it is kept in the transcript for the tool cards only.
 *
 * It is left out before the results are aged, because their age is counted in
 * assistant rows: a silent tool step is no answer, and one question that took
 * three of them would shorten its own first result. A tool step that carries
 * prose still counts as an answer.
 *
 * With one voice in the chat every assistant row is the model's own. With more,
 * pass the answering `seat`: only its rows are, and another character's become
 * user messages that begin with that character's name, by the Salon's own
 * attribution. Otherwise the model takes them for its own words, and a request
 * that ends with one is refused by some models.
 */
export function replayStoredHistory(
  rows: Parameters<typeof buildConversationMessages>[0],
  connectionProfile: Pick<ConnectionProfile, 'toolResultVerbatimTurns'>,
  seat?: ReplayingSeat,
): ReplayedMessage[] {
  const spokenRows = rows.filter((row) => !isSilentReply(row))
  const { conversationMessages, messagesWithParticipants } = buildConversationMessages(
    spokenRows,
    seat !== undefined,
    resolveToolResultVerbatimTurns(connectionProfile),
  )
  const spoken = messagesWithParticipants ?? conversationMessages
  logger.debug('Stored history replayed for a model', {
    rows: rows.length,
    sent: spoken.length,
    silentAssistantRows: rows.length - spokenRows.length,
    seat: seat?.participantId,
  })
  if (seat) {
    return attributeMessagesForCharacter(spoken, seat.participantId, seat.names).map((m) => {
      if (m.role === 'assistant') return { role: 'assistant', content: m.content, id: m.id }
      // A seat whose character cannot be read still has to be told from the operator.
      const name = m.name ?? (m.participantId ? 'Character' : undefined)
      return { role: 'user', content: name ? buildNamePrefixedContent(name, m.content) : m.content, id: m.id }
    })
  }
  return spoken.map((m) => ({
    role: m.role === 'ASSISTANT' ? 'assistant' : 'user',
    content: m.content,
    id: m.id,
  }))
}
