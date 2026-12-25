/**
 * The server side of Stop for a conversation outside the Salon: the Brahma
 * Console, Calliope and the help chat, each through its own `?action=stop-turn`.
 *
 * The same door as the Salon's Stop (`stopActiveTurns`,
 * `lib/chat/turn-control.ts`), without the pause that only a room with a
 * rotation needs. The run keeps what had streamed as its reply, starts no
 * further tool or model call, and closes its own stream; this answers once it
 * has, or after the wait is up.
 *
 * Aborting the request does not stop a run: it goes on without its client.
 *
 * @module lib/api/stop-conversation
 */

import { successResponse, type ApiResponse } from '@/lib/api/responses'
import { stopActiveTurns } from '@/lib/chat/turn-control'
import { logger } from '@/lib/logger'

/** The caller has already checked that the chat is one of its surface's own. */
export async function handleStopConversation(chatId: string, surface: string): Promise<ApiResponse> {
  const { stopped, settled } = await stopActiveTurns(chatId)
  logger.info('[Interrupt] Stop handled for a conversation', { surface, chatId, stopped, settled })
  return successResponse({ stopped, settled })
}
