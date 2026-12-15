/**
 * The `scene-close` pass: a close's confirmed items, admitted as memories for
 * their witnesses. It makes no model call.
 *
 * - One episodic memory per item, for each of the item's witnesses, through
 *   `admitCandidate`. The event time is resolved from the item's messages.
 * - Each memory is linked to that character's per-turn fragments from the
 *   item's range (`linkFragments`). The memories of one close are siblings:
 *   none is linked as a fragment of another; their shared `sceneCloseId` ties
 *   them together.
 * - After admitting, it retires the automatic episodes (rows carrying
 *   `AUTOMATIC_EPISODE_KEYWORD`; never the per-turn EVENT memories) whose
 *   source message lies inside the stretch, for each holder that received a
 *   close memory, and only for those. One that straddles the stretch's start
 *   (a linked fragment from before it) is left. Admission searches past the
 *   doomed episodes, so a close memory never folds into one of them.
 * - When at least one memory was admitted, it moves the `episode-fold` cursor
 *   to the close's last message if the cursor is behind it. A close that
 *   admitted nothing (the embedding provider down, every witness archived)
 *   retires nothing and leaves the cursor, so the automatic episodes stand.
 *
 * Runs in the job child (a MEMORY_EXTRACTION job with `pass: 'scene-close'`);
 * admission goes to the parent over its host-RPC as for every memory a job
 * forms. A `dismissed` close does none of this.
 *
 * @module scene-close/pass
 */

import { getRepositories } from '@/lib/repositories/factory'
import { admitCandidate, admissionInserted } from '@/lib/memory/admission'
import { MemoryCandidateSchema } from '@/lib/memory/candidate'
import { retireMemories } from '@/lib/memory/retire'
import { linkFragments } from '@/lib/memory/extraction/fragments'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import type { Memory } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { closeEndIndex, loadChatLedgerView } from './stretch'

const moduleLogger = logger.child({ module: 'scene-close.pass' })

/** Importance of a close's memory: the operator confirmed it. */
export const SCENE_CLOSE_MEMORY_IMPORTANCE = 0.7

export interface SceneClosePassResult {
  sceneCloseId: string
  admitted: number
  notAdmitted: number
  episodesRetired: number
  skippedReason?: string
}

/** Whether a row is an automatic episode (the `episode-fold` pass), not a per-turn EVENT memory. */
export function isAutomaticEpisode(memory: Pick<Memory, 'kind' | 'source' | 'sceneCloseId' | 'keywords'>): boolean {
  return memory.kind === 'episodic' && memory.source === 'AUTO' && !memory.sceneCloseId
    && (memory.keywords ?? []).includes(AUTOMATIC_EPISODE_KEYWORD)
}

/** The automatic episodes a close replaces: inside the stretch, not straddling its start. */
export function episodesInsideStretch(
  memories: readonly Memory[],
  stretchIds: ReadonlySet<string>,
  beforeStretchIds: ReadonlySet<string>,
): string[] {
  const byId = new Map(memories.map(m => [m.id, m]))
  return memories
    .filter(isAutomaticEpisode)
    .filter(m => !!m.sourceMessageId && stretchIds.has(m.sourceMessageId))
    .filter(m => !(m.relatedMemoryIds ?? []).some(id => {
      const fragment = byId.get(id)
      return !!fragment?.sourceMessageId && beforeStretchIds.has(fragment.sourceMessageId)
    }))
    .map(m => m.id)
}

export async function runSceneClosePass(sceneCloseId: string): Promise<SceneClosePassResult> {
  const repos = getRepositories()
  const result: SceneClosePassResult = { sceneCloseId, admitted: 0, notAdmitted: 0, episodesRetired: 0 }
  const close = await repos.chatSceneCloses.findById(sceneCloseId)
  if (!close) return { ...result, skippedReason: 'no-close' }
  if (close.kind === 'dismissed') return { ...result, skippedReason: 'dismissed' }

  const view = await loadChatLedgerView(close.chatId)
  const previous = view.closes.filter(c => c.seq < close.seq).pop() ?? null
  const startIndex = closeEndIndex(view.messages, previous) + 1
  const endIndex = closeEndIndex(view.messages, close)
  const stretch = view.messages.slice(startIndex, endIndex + 1)
  const stretchIds = new Set(stretch.map(m => m.id))
  const beforeIds = new Set(view.messages.slice(0, startIndex).map(m => m.id))
  const byId = new Map(view.messages.map(m => [m.id, m]))
  const order = new Map(view.messages.map((m, i) => [m.id, i]))

  // The automatic episodes the close's own memories replace, by holder. They
  // are retired after admission, and only for a holder that got a memory.
  const doomedByHolder = new Map<string, string[]>()
  try {
    const chatMemories = await repos.memories.findByChatId(close.chatId)
    const holderOf = new Map(chatMemories.map(m => [m.id, m.characterId]))
    for (const id of episodesInsideStretch(chatMemories, stretchIds, beforeIds)) {
      const holder = holderOf.get(id)
      if (!holder) continue
      doomedByHolder.set(holder, [...(doomedByHolder.get(holder) ?? []), id])
    }
  } catch (error) {
    moduleLogger.warn('Could not read the automatic episodes inside the stretch; none will be retired', {
      sceneCloseId,
      error: getErrorMessage(error),
    })
  }
  const doomed = [...doomedByHolder.values()].flat()

  const written = new Set<string>()
  const admittedHolders = new Set<string>()
  for (const item of close.record) {
    const lastId = item.lastMessageId ?? close.throughMessageId
    const firstIdx = item.firstMessageId ? order.get(item.firstMessageId) : undefined
    const lastIdx = order.get(lastId)
    const rangeIds = firstIdx !== undefined && lastIdx !== undefined
      ? view.messages.slice(firstIdx, lastIdx + 1).map(m => m.id)
      : stretch.map(m => m.id)
    const anchorIso = byId.get(lastId)?.createdAt ?? close.throughAt
    const anchorMs = Date.parse(anchorIso)

    for (const characterId of item.witnessCharacterIds) {
      try {
        const character = await repos.characters.findByIdRaw(characterId)
        if (!character || character.archivedAt) {
          result.notAdmitted++
          continue
        }
        const candidate = MemoryCandidateSchema.parse({
          content: item.text,
          summary: item.lead,
          keywords: [],
          targeting: { temporal: 'past', scope: 'wide', context: 'history' },
          importance: SCENE_CLOSE_MEMORY_IMPORTANCE,
          kind: 'episodic',
          when: item.timePhrase ?? null,
          entities: [],
          tags: [],
          subject: { holderId: characterId, aboutId: null },
          provenance: {
            source: 'AUTO',
            witnessedContext: view.chat.chatType === 'autonomous' ? 'autonomous_room' : 'user_present',
            chatId: close.chatId,
            projectId: view.chat.projectId ?? null,
            sourceMessageId: lastId,
            anchorTimeMs: Number.isFinite(anchorMs) ? anchorMs : Date.now(),
            pass: 'scene-close',
            sceneCloseId: close.id,
          },
        })
        const outcome = await admitCandidate(
          candidate,
          { occurredAt: Number.isFinite(anchorMs) ? new Date(anchorMs).toISOString() : null, narrativeTime: item.timePhrase ?? null },
          { userId: SINGLE_USER_ID, searchPast: doomed },
        )
        if (!outcome.memory) {
          result.notAdmitted++
          continue
        }
        result.admitted++
        admittedHolders.add(characterId)
        written.add(outcome.memory.id)
        // Only an inserted row is this close's memory; a reinforce or absorb
        // names a row that already existed, perhaps one of the fragments.
        if (!admissionInserted(outcome)) continue
        try {
          await linkFragments(characterId, outcome.memory.id, outcome.memory.relatedMemoryIds ?? [], rangeIds, written)
        } catch (error) {
          moduleLogger.warn('Could not link a close memory to its fragments', {
            sceneCloseId,
            characterId,
            error: getErrorMessage(error),
          })
        }
      } catch (error) {
        result.notAdmitted++
        moduleLogger.warn('A close memory could not be admitted; continuing', {
          sceneCloseId,
          characterId,
          error: getErrorMessage(error),
        })
      }
    }
  }

  // Retire the automatic episodes the close's memories replaced: a holder's
  // only once that holder's memory is in.
  const retire = [...admittedHolders].flatMap(holder => doomedByHolder.get(holder) ?? [])
  const kept = doomed.length - retire.length
  if (kept > 0) {
    moduleLogger.debug('Automatic episodes kept for holders that got no close memory', { sceneCloseId, kept })
  }
  if (retire.length > 0) {
    try {
      const report = await retireMemories(retire, { reason: 'scene-close' })
      result.episodesRetired = report.retired
    } catch (error) {
      moduleLogger.warn('Could not retire the automatic episodes inside the stretch', {
        sceneCloseId,
        error: getErrorMessage(error),
      })
    }
  }

  // The automatic episode pass starts after the close, once the close has
  // memories to stand in for it.
  if (result.admitted === 0) {
    moduleLogger.info('Scene close admitted no memory; the automatic episodes and their cursor are left', {
      ...result,
      items: close.record.length,
    })
    return result
  }
  try {
    const cursor = await repos.memoryExtractionCursors.findCursor(close.chatId, 'episode-fold')
    const cursorIdx = cursor ? order.get(cursor) ?? -1 : -1
    if (cursorIdx < endIndex && endIndex >= 0) {
      await repos.memoryExtractionCursors.setCursor(close.chatId, 'episode-fold', view.messages[endIndex].id)
    }
  } catch (error) {
    moduleLogger.warn('Could not move the episode cursor past the close', { sceneCloseId, error: getErrorMessage(error) })
  }

  moduleLogger.info('Scene-close memories admitted', { ...result, items: close.record.length })
  return result
}
