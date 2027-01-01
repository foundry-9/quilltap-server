/**
 * Whether the room is paused, asked as a turn closes.
 *
 * The chat a turn holds was read before the model spoke. The operator may have
 * pressed Pause or Resume since, and the chain that follows goes by this answer.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { getErrorMessage } from '@/lib/error-utils'
import type { getRepositories } from '@/lib/repositories/factory'

const logger = createServiceLogger('PauseNow')

/**
 * The chat's pause as it stands. When it cannot be read, or the chat has gone,
 * the answer is `atStart`, the pause the turn began with: the reply is saved,
 * so nothing here may fail the turn.
 */
export async function readPauseNow(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  atStart: boolean | undefined,
): Promise<boolean> {
  const before = atStart === true
  try {
    const fresh = await repos.chats.findById(chatId)
    const now = fresh ? fresh.isPaused === true : before
    logger.debug('[PauseNow] Pause read as the turn closes', { chatId, atStart: before, now })
    return now
  } catch (error) {
    if (!isUnreadableError(error)) throw error
    logger.warn('[PauseNow] Could not read whether the chat is paused; the pause the turn began with stands', {
      chatId,
      atStart: before,
      error: getErrorMessage(error),
    })
    return before
  }
}
