/**
 * What a chat's memory regenerate leaves alone, because the rebuild would not
 * write it again.
 *
 * First, the memories of a holder who has no seat in the chat. Extraction
 * writes for the seats, whatever their status, and for nobody else: not for a
 * character imported as a duplicate, whose memories name the original's chat,
 * nor for one who answered a question here without joining.
 *
 * Second, what follows from the chat's scene closes. A close's memories are what the operator confirmed, so the chat wipe spares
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
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { ChatSceneClose } from '@/lib/schemas/history.types'
import { UUIDSchema } from '@/lib/schemas/common.types'
import { MemoryKindEnum } from '@/lib/schemas/memory.types'
import type { StoredChatMemory } from '@/lib/database/repositories/memories.repository'
import { AUTOMATIC_EPISODE_KEYWORD, isAutomaticEpisode } from '@/lib/memory/origin-keywords'
import { closeEndIndex } from './stretch'

export interface MemoryRebuildPlan {
  /** Where the episode pass starts reading: after this message, or from the start of the chat. */
  resumeAfterMessageId: string | null
  /** The memories the wipe must keep: the rebuild would not write them again. */
  keepIds: string[]
}

/**
 * Whether a stored row is an automatic episode, or may be one: a kind that is
 * not a known value, or keywords that do not parse, is taken for an episode's,
 * and the rest of the row decides.
 */
function mayBeAutomaticEpisode(row: StoredChatMemory): boolean {
  return isAutomaticEpisode({
    ...row,
    // An empty column reads as the schema's default, as a validated read has it.
    kind: MemoryKindEnum.safeParse(row.kind ?? 'semantic').success ? row.kind : 'episodic',
    keywords: row.keywords ?? [AUTOMATIC_EPISODE_KEYWORD],
  })
}

/** Whether the line a row is stamped with is covered, or is no id at all, so that its place cannot be told. */
function mayBeCovered(sourceMessageId: string | null | undefined, covered: ReadonlySet<string>): boolean {
  if (sourceMessageId === null || sourceMessageId === undefined) return false
  return covered.has(sourceMessageId) || !UUIDSchema.safeParse(sourceMessageId).success
}

/** The episode pass's part of the plan: where it resumes, and the automatic episodes before that point. */
function planEpisodeRebuild(
  chatId: string,
  closes: readonly ChatSceneClose[],
  memories: readonly StoredChatMemory[],
  messages: readonly MessageEvent[],
): MemoryRebuildPlan {
  const nothing: MemoryRebuildPlan = { resumeAfterMessageId: null, keepIds: [] }
  if (closes.length === 0) return nothing

  const remembered = new Set(memories.flatMap(m => (m.sceneCloseId ? [m.sceneCloseId] : [])))
  // A close that admitted nothing left the episodes and the cursor alone; so does this.
  const latest = closes.filter(c => remembered.has(c.id)).pop() ?? null
  const endIndex = closeEndIndex(messages, latest)
  if (endIndex < 0) return nothing

  const covered = new Set(messages.slice(0, endIndex + 1).map(m => m.id))
  const keepIds = memories
    .filter(m => mayBeAutomaticEpisode(m) && mayBeCovered(m.sourceMessageId, covered))
    .map(m => m.id)
  logger.debug('[SceneClose] Episode rebuild resumes after the latest remembered close', {
    chatId,
    sceneCloseId: latest?.id,
    closes: closes.length,
    keptEpisodes: keepIds.length,
  })
  return { resumeAfterMessageId: messages[endIndex].id, keepIds }
}

/**
 * What a regenerate of a living chat keeps, and where its episode pass starts.
 * The regenerate and the extraction dry run both ask here.
 *
 * The memories are read raw: the wipe takes rows that do not validate, so the
 * ones to keep must be told from the same rows. A doubt keeps the row: at
 * worst it is written again beside it, where a wrong wipe loses it.
 *
 * @param chat its seats as stored, the removed ones included.
 * @param messages the chat's transcript, in order (`loadChatMessageEvents`).
 */
export async function planMemoryRebuild(
  chat: Pick<ChatMetadata, 'id' | 'participants'>,
  messages: readonly MessageEvent[],
): Promise<MemoryRebuildPlan> {
  const repos = getRepositories()
  // The closes first, so that what a close read here had written is among the rows.
  const closes = await repos.chatSceneCloses.findByChatId(chat.id)
  const memories = await repos.memories.findStoredRowsByChatId(chat.id)

  const episodes = planEpisodeRebuild(chat.id, closes, memories, messages)
  const seated = new Set(chat.participants.map(p => p.characterId))
  const unseated = memories.filter(m => !seated.has(m.characterId)).map(m => m.id)
  logger.debug('[MemoryRebuild] Planned what a regenerate keeps', {
    chatId: chat.id,
    memories: memories.length,
    keptEpisodes: episodes.keepIds.length,
    keptOfUnseatedHolders: unseated.length,
  })
  return { ...episodes, keepIds: [...new Set([...episodes.keepIds, ...unseated])] }
}
