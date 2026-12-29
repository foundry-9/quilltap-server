/**
 * Reading a closed scene back: a close id resolves through the ledger to its
 * chat and the ids of its stretch's messages. Read-only; safe in the job
 * child.
 *
 * @module scene-close/resolve
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { closeEndIndex } from './stretch'

/**
 * A close's chat and the message ids of its stretch, or null when the close is
 * gone. A failed read throws, so that it is not told as "no such scene".
 */
export async function resolveSceneStretch(sceneCloseId: string): Promise<{ chatId: string; messageIds: Set<string> } | null> {
  const repos = getRepositories()
  const close = await repos.chatSceneCloses.findById(sceneCloseId)
  if (!close) {
    logger.debug('[SceneClose] No such close to read', { sceneCloseId })
    return null
  }
  const [events, closes] = await Promise.all([
    repos.chats.getMessages(close.chatId),
    repos.chatSceneCloses.findByChatId(close.chatId),
  ])
  const messages = events.filter(e => e.type === 'message') as Parameters<typeof closeEndIndex>[0]
  const previous = closes.filter(c => c.seq < close.seq).pop() ?? null
  const start = closeEndIndex(messages, previous) + 1
  const end = closeEndIndex(messages, close)
  if (end < start) return { chatId: close.chatId, messageIds: new Set() }
  return { chatId: close.chatId, messageIds: new Set(messages.slice(start, end + 1).map(m => m.id)) }
}
