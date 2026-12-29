/**
 * The `scene-close` pass: a close's confirmed items, admitted as memories for
 * their witnesses. It makes no model call.
 *
 * - One episodic memory per item, for each of the item's witnesses, through
 *   `admitConfirmedText`. The event time is resolved from the item's messages.
 * - When a witness missed out for a reason that may pass (the embedding
 *   provider down, a read that failed), the pass throws once every witness has
 *   had its try, before it retires an episode or moves the cursor. The job's
 *   retry admits the ones missing and does the rest.
 * - Each memory is linked to that character's per-turn fragments from the
 *   item's range (`linkFragments`). The memories of one close are siblings:
 *   none is linked as a fragment of another, whichever attempt wrote it; their
 *   shared `sceneCloseId` ties them together.
 * - After admitting, it retires the automatic episodes (rows carrying
 *   `AUTOMATIC_EPISODE_KEYWORD`; never the per-turn EVENT memories) whose
 *   source message lies inside the stretch, for each holder that received a
 *   close memory, and only for those. One that straddles the stretch's start
 *   (a linked fragment from before it) is left. Admission searches past the
 *   doomed episodes, so a close memory never folds into one of them.
 * - When at least one memory was admitted, it moves the `episode-fold` cursor
 *   to the close's last message if the cursor is behind it. The parent
 *   compares and writes in one step and commits at once (`liveCursorStore`),
 *   so a fold or catch-up that reads further meanwhile is never taken back
 *   (#1123), and the cursor stands if the job then fails: the retry retires
 *   the episodes. A close that
 *   admitted nothing (nothing set up to embed with, every witness archived)
 *   retires nothing and leaves the cursor, so the automatic episodes stand.
 *
 * Runs in the job child (a MEMORY_EXTRACTION job with `pass: 'scene-close'`);
 * admission goes to the parent over its host-RPC as for every memory a job
 * forms. A `dismissed` close does none of this.
 *
 * Also here: {@link runRemovedStretchEpisodes}, which writes the automatic
 * episodes again for the stretch of a removed close once the episode cursor
 * has already read past it (#677), without moving that cursor.
 *
 * @module scene-close/pass
 */

import { getRepositories } from '@/lib/repositories/factory'
import { admitConfirmedText, admissionInserted, type ConfirmedTextAttempt } from '@/lib/memory/admission'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { retireMemories } from '@/lib/memory/retire'
import { linkFragments } from '@/lib/memory/extraction/fragments'
import { isAutomaticEpisode } from '@/lib/memory/origin-keywords'
import type { Memory } from '@/lib/schemas/types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { closeEndIndex, loadChatLedgerView } from './stretch'
import { runFoldPass, type FoldResult } from '@/lib/memory/extraction/fold'
import { liveCursorStore, memoryCursorStore } from '@/lib/memory/extraction/cursors'
import { emptyPassResult } from '@/lib/memory/extraction/run'
import type { ExtractionContext } from '@/lib/memory/extraction/context'
import type { EpisodeRangePayload } from '@/lib/background-jobs/queue-service'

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

export { isAutomaticEpisode }

/** What {@link episodesInsideStretch} reads of a memory, validated or as stored (`null` is a list that does not parse). */
type EpisodeRow = Pick<Memory, 'id' | 'characterId' | 'kind' | 'source' | 'sceneCloseId' | 'sourceMessageId'>
  & { keywords: readonly string[] | null; relatedMemoryIds: readonly string[] | null }

/**
 * The automatic episodes a close replaces: inside the stretch, not straddling
 * its start. One whose links do not parse may straddle it, and is left out.
 */
export function episodesInsideStretch(
  memories: readonly EpisodeRow[],
  stretchIds: ReadonlySet<string>,
  beforeStretchIds: ReadonlySet<string>,
): string[] {
  const byId = new Map(memories.map(m => [m.id, m]))
  return memories
    .filter(isAutomaticEpisode)
    .filter(m => !!m.sourceMessageId && stretchIds.has(m.sourceMessageId))
    .filter(m => m.relatedMemoryIds !== null)
    .filter(m => !(m.relatedMemoryIds ?? []).some(id => {
      const fragment = byId.get(id)
      return !!fragment?.sourceMessageId && beforeStretchIds.has(fragment.sourceMessageId)
    }))
    .map(m => m.id)
}

/**
 * The holders who still keep automatic episodes inside a stretch (not
 * straddling its start, as {@link episodesInsideStretch} counts them). A close
 * retires a holder's episodes only when that holder got a close memory, so
 * after the close is removed these holders need no new ones.
 */
export function holdersKeepingEpisodes(
  memories: readonly EpisodeRow[],
  stretchIds: ReadonlySet<string>,
  beforeStretchIds: ReadonlySet<string>,
): string[] {
  const holderOf = new Map(memories.map(m => [m.id, m.characterId]))
  const holders = new Set<string>()
  for (const id of episodesInsideStretch(memories, stretchIds, beforeStretchIds)) {
    const holder = holderOf.get(id)
    if (holder) holders.add(holder)
  }
  return [...holders]
}

/**
 * Admit a close's confirmed items for `job`, the attempt that asks.
 *
 * @throws when a witness missed out for a reason that may pass, or the close,
 *   its chat or the chat's memories could not be read
 */
export async function runSceneClosePass(sceneCloseId: string, job: ConfirmedTextAttempt): Promise<SceneClosePassResult> {
  const repos = getRepositories()
  const result: SceneClosePassResult = { sceneCloseId, admitted: 0, notAdmitted: 0, episodesRetired: 0 }
  // Strict: a close that could not be read is not one that was removed.
  const close = await withStrictRepositoryFailures(() => repos.chatSceneCloses.findById(sceneCloseId))
  if (!close) return { ...result, skippedReason: 'no-close' }
  if (close.kind === 'dismissed') return { ...result, skippedReason: 'dismissed' }

  const view = await withStrictRepositoryFailures(() => loadChatLedgerView(close.chatId))
  const previous = view.closes.filter(c => c.seq < close.seq).pop() ?? null
  const startIndex = closeEndIndex(view.messages, previous) + 1
  const endIndex = closeEndIndex(view.messages, close)
  const stretch = view.messages.slice(startIndex, endIndex + 1)
  const stretchIds = new Set(stretch.map(m => m.id))
  const beforeIds = new Set(view.messages.slice(0, startIndex).map(m => m.id))
  const byId = new Map(view.messages.map(m => [m.id, m]))
  const order = new Map(view.messages.map((m, i) => [m.id, i]))

  // The automatic episodes the close's own memories replace, by holder. They
  // are retired after admission, and only for a holder that got a memory. Read
  // raw, so that an episode whose row does not validate is replaced as well. A
  // failed read throws, before anything is admitted: with no doomed episodes a
  // close memory could fold into one, and all of them would stay.
  const chatMemories = await repos.memories.findStoredRowsByChatId(close.chatId)
  const holderOf = new Map(chatMemories.map(m => [m.id, m.characterId]))
  const doomedByHolder = new Map<string, string[]>()
  for (const id of episodesInsideStretch(chatMemories, stretchIds, beforeIds)) {
    const holder = holderOf.get(id)
    if (!holder) continue
    doomedByHolder.set(holder, [...(doomedByHolder.get(holder) ?? []), id])
  }
  const doomed = [...doomedByHolder.values()].flat()

  // The close's memories so far, those of an earlier attempt included: siblings,
  // never fragments of one another.
  const written = new Set(chatMemories.filter(m => m.sceneCloseId === close.id).map(m => m.id))
  moduleLogger.debug('Admitting the memories of a closed scene', {
    sceneCloseId,
    jobId: job.id,
    attempt: job.attempts,
    alreadyWritten: written.size,
    episodesToReplace: doomed.length,
  })
  const admittedHolders = new Set<string>()
  const missed: string[] = []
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
      const admission = await admitConfirmedText(
        {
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
        },
        { occurredAt: Number.isFinite(anchorMs) ? new Date(anchorMs).toISOString() : null, narrativeTime: item.timePhrase ?? null },
        job,
        { searchPast: doomed },
      )
      if (admission.kind === 'dropped' || admission.kind === 'missed') {
        result.notAdmitted++
        if (admission.kind === 'missed') missed.push(admission.reason)
        continue
      }
      const { memory } = admission
      result.admitted++
      admittedHolders.add(characterId)
      written.add(memory.id)
      // Only a row this close wrote is its memory; a reinforce or absorb names
      // one that already existed, perhaps one of the fragments.
      const own = admission.kind === 'admitted' ? admissionInserted(admission.outcome) : memory.sceneCloseId === close.id
      if (!own) continue
      try {
        await linkFragments(characterId, memory.id, memory.relatedMemoryIds ?? [], rangeIds, written)
      } catch (error) {
        moduleLogger.warn('Could not link a close memory to its fragments', {
          sceneCloseId,
          characterId,
          error: getErrorMessage(error),
        })
      }
    }
  }

  if (missed.length > 0) {
    const offered = close.record.reduce((n, item) => n + item.witnessCharacterIds.length, 0)
    moduleLogger.warn('Scene close left memories unwritten; the automatic episodes and their cursor wait for the retry', {
      ...result,
      jobId: job.id,
      attempt: job.attempts,
      missed: missed.length,
    })
    throw new Error(`${missed.length} of ${offered} memories of a closed scene were not saved: ${missed.at(-1)}`)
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
    if (endIndex >= 0) {
      const cursorStandsAt = await liveCursorStore(close.chatId)
        .advance('episode-fold', view.messages[endIndex].id, stretch.map(m => m.id))
      moduleLogger.debug('Episode cursor moved past the close, or already further on', {
        sceneCloseId,
        chatId: close.chatId,
        closeEndsAt: view.messages[endIndex].id,
        cursorStandsAt,
      })
    }
  } catch (error) {
    moduleLogger.warn('Could not move the episode cursor past the close', { sceneCloseId, error: getErrorMessage(error) })
  }

  moduleLogger.info('Scene-close memories admitted', { ...result, items: close.record.length })
  return result
}

function rangeSkipped(skippedReason: string): FoldResult {
  return { ...emptyPassResult('episode-fold'), slices: 0, slicesDeferred: 0, cursorAdvancedTo: null, skippedReason }
}

/**
 * Write the automatic episodes again for the stretch of a removed close
 * (#677). Queued by `removeLatestClose` when the `episode-fold` cursor had
 * already read past the close: moving the cursor back would re-read every
 * later stretch too, so this reads only the removed one and never touches the
 * chat's cursor. The fold runner reads through an in-memory cursor seeded at
 * the range's start; `cursorAdvancedTo` on the result is how far the range
 * was read, which a continuation starts after.
 *
 * Skips, doing nothing, when:
 *  - `range-gone`: a message bounding the range was deleted;
 *  - `closed-again`: a close now covers part of the range (its own memories
 *    stand in for the episodes);
 *  - `cursor-behind`: the chat's episode cursor has since moved back to or
 *    before the range's end (a regenerate), so the ordinary pass reads it.
 *
 * Holders in `skipCharacterIds` still keep their episodes for the stretch and
 * get none written.
 */
export async function runRemovedStretchEpisodes(ctx: ExtractionContext, range: EpisodeRangePayload): Promise<FoldResult> {
  const chatId = ctx.chat.id
  const log = { chatId, sceneCloseId: range.sceneCloseId, afterMessageId: range.afterMessageId, throughMessageId: range.throughMessageId }
  const messages = await ctx.messages()
  const throughIdx = messages.findIndex(m => m.id === range.throughMessageId)
  const afterIdx = range.afterMessageId ? messages.findIndex(m => m.id === range.afterMessageId) : -1
  if (throughIdx === -1 || (range.afterMessageId && afterIdx === -1)) {
    moduleLogger.info('A removed close\'s stretch lost a bounding message; its episodes are not rewritten', log)
    return rangeSkipped('range-gone')
  }
  const startIdx = afterIdx + 1
  if (startIdx > throughIdx) return rangeSkipped('empty-window')

  const repos = getRepositories()
  const closes = await repos.chatSceneCloses.findByChatId(chatId)
  const latestEnd = closeEndIndex(messages, closes[closes.length - 1] ?? null)
  if (latestEnd >= startIdx) {
    moduleLogger.info('A close covers the removed stretch again; its episodes are not rewritten', { ...log, latestEnd })
    return rangeSkipped('closed-again')
  }
  const cursor = await repos.memoryExtractionCursors.findCursor(chatId, 'episode-fold')
  const cursorIdx = cursor ? messages.findIndex(m => m.id === cursor) : -1
  if (cursorIdx < throughIdx) {
    moduleLogger.info('The episode cursor is back at or before the removed stretch; the ordinary pass will read it', { ...log, cursor })
    return rangeSkipped('cursor-behind')
  }

  moduleLogger.debug('Writing the automatic episodes again for a removed close\'s stretch', {
    ...log,
    messages: throughIdx - startIdx + 1,
    skipCharacterIds: range.skipCharacterIds.length,
  })
  const ranged: ExtractionContext = {
    ...ctx,
    cursors: memoryCursorStore(chatId, range.afterMessageId ? { 'episode-fold': range.afterMessageId } : {}),
  }
  return runFoldPass(ranged, 'episode-fold', {
    windowMessages: messages.slice(startIdx, throughIdx + 1),
    coverThroughMessageId: range.throughMessageId,
    skipHolderIds: new Set(range.skipCharacterIds),
  })
}
