/**
 * The pause a hard stop leaves behind.
 *
 * A stopped chain is announced to the client as paused (`endChainOnStop`), so
 * a room with a rotation is stored as paused whichever way it was stopped: by
 * the operator's Stop (`?action=stop-turn`) or by the lock.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { isMultiCharacterChat } from '@/lib/chat/turn-manager'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata } from '@/lib/schemas/types'

const logger = createServiceLogger('StopPause')

/** Pause the room a stop is ending, if it has a rotation. Returns whether it is one that pauses; false when the chat has gone. */
export async function pauseForStop(
  repos: ReturnType<typeof getRepositories>,
  chat: ChatMetadata,
): Promise<boolean> {
  const pauses = chat.chatType !== 'autonomous' && isMultiCharacterChat(chat.participants)
  if (pauses && !chat.isPaused) {
    if ((await repos.chats.update(chat.id, { isPaused: true })) === null) {
      logger.debug('[StopPause] The chat went before it was paused', { chatId: chat.id })
      return false
    }
  }
  logger.debug('[StopPause] Room considered for a pause at a stop', {
    chatId: chat.id,
    pauses,
    wasPaused: !!chat.isPaused,
  })
  return pauses
}
