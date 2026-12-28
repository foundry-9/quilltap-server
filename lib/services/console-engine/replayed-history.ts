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

import { createServiceLogger } from '@/lib/logging/create-logger'
import { resolveToolResultVerbatimTurns } from '@/lib/llm/connection-profile-utils'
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

/**
 * The stored rows of a conversation, as messages for a model. Built by the
 * Salon's own `buildConversationMessages`: each stored tool result becomes a
 * `[Tool Result: …]` user message, shortened to a note once it is older than
 * the profile's `toolResultVerbatimTurns`. An assistant row with no text is
 * left out; it is kept in the transcript for the tool cards only.
 */
export function replayStoredHistory(
  rows: Parameters<typeof buildConversationMessages>[0],
  connectionProfile: Pick<ConnectionProfile, 'toolResultVerbatimTurns'>,
): ReplayedMessage[] {
  const { conversationMessages } = buildConversationMessages(
    rows,
    false,
    resolveToolResultVerbatimTurns(connectionProfile),
  )
  const spoken = conversationMessages.filter((m) => m.role !== 'ASSISTANT' || !!m.content?.trim())
  logger.debug('Stored history replayed for a model', {
    rows: rows.length,
    sent: spoken.length,
    silentAssistantRows: conversationMessages.length - spoken.length,
  })
  return spoken.map((m) => ({
    role: m.role === 'ASSISTANT' ? 'assistant' : 'user',
    content: m.content,
    id: m.id,
  }))
}
