/**
 * What a chat's memory regenerate leaves alone because of its scene closes.
 *
 * A close's memories are what the operator confirmed, so the chat wipe spares
 * them (`retireChatMemories`). The automatic episodes follow from that: a close
 * moves the `episode-fold` cursor past its last message, because its own
 * memories stand in for the episodes there. A regenerate that read the closed
 * stretch again from the start would write those episodes beside them. So the
 * episode pass resumes after the latest close that has memories, and the
 * automatic episodes before that point (holders who were not witnesses keep
 * theirs), which nothing would write again, stay as well.
 *
 * @module scene-close/regenerate
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import type { MessageEvent } from '@/lib/schemas/types'
import { isAutomaticEpisode } from './pass'
import { closeEndIndex } from './stretch'

export interface EpisodeRebuildPlan {
  /** Where the episode pass starts reading: after this message, or from the start of the chat. */
  resumeAfterMessageId: string | null
  /** Automatic episodes the wipe must keep. */
  keepIds: string[]
}

/** @param messages the chat's transcript, in order (`loadChatMessageEvents`). */
export async function planEpisodeRebuild(chatId: string, messages: readonly MessageEvent[]): Promise<EpisodeRebuildPlan> {
  const repos = getRepositories()
  const nothing: EpisodeRebuildPlan = { resumeAfterMessageId: null, keepIds: [] }
  const closes = await repos.chatSceneCloses.findByChatId(chatId)
  if (closes.length === 0) return nothing

  const memories = await repos.memories.findByChatId(chatId)
  const remembered = new Set(memories.flatMap(m => (m.sceneCloseId ? [m.sceneCloseId] : [])))
  // A close that admitted nothing left the episodes and the cursor alone; so does this.
  const latest = closes.filter(c => remembered.has(c.id)).pop() ?? null
  const endIndex = closeEndIndex(messages, latest)
  if (endIndex < 0) return nothing

  const covered = new Set(messages.slice(0, endIndex + 1).map(m => m.id))
  const keepIds = memories
    .filter(m => isAutomaticEpisode(m) && !!m.sourceMessageId && covered.has(m.sourceMessageId))
    .map(m => m.id)
  logger.debug('[SceneClose] Episode rebuild resumes after the latest remembered close', {
    chatId,
    sceneCloseId: latest?.id,
    closes: closes.length,
    keptEpisodes: keepIds.length,
  })
  return { resumeAfterMessageId: messages[endIndex].id, keepIds }
}
