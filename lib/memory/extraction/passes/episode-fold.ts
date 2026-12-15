/**
 * The `episode-fold` pass: 0–2 consolidated, dated episode records over a
 * folded stretch (episodic spine — creation-side keystone), written as
 * `kind: 'episodic'` memories for every present character, and linked to each
 * character's per-turn fragment memories from the same stretch so one-hop
 * expansion can pull the fragments when the episode surfaces.
 *
 * A `when` phrase resolves against the stretch's newest message (the clock the
 * model was shown), falling back to its oldest; the row's `createdAt` is the
 * stretch's newest message, never the event date.
 *
 * @module memory/extraction/passes/episode-fold
 */

import { logger } from '@/lib/logger'
import { admissionInserted } from '../../admission'
import { linkFragments } from '../fragments'
import { parseEpisodeDrafts } from '../parse'
import { buildEpisodeFoldMessages, FOLD_EPISODE_CAP } from '../prompts/episode'
import { clockAt, type ExtractionContext } from '../context'
import type { AdmittedCandidate, ExtractionPass, PassCall } from '../run'
import { stretchHeardByRoom, type TranscriptWindow } from '../window'
import { getErrorMessage } from '@/lib/error-utils'

export { MAX_FRAGMENT_LINKS } from '../fragments'

export interface EpisodeFoldPassOptions {
  /**
   * Holders (character ids) to write no episode for. Re-episoding a removed
   * scene close's stretch skips the holders who still keep their automatic
   * episodes there, so each holder has the stretch's episodes exactly once.
   */
  skipHolderIds?: ReadonlySet<string>
}

/**
 * A fresh episode pass. It remembers the episodes it has written, so an
 * episode is never linked as a fragment of a later one in the same run.
 */
export function episodeFoldPass(options: EpisodeFoldPassOptions = {}): ExtractionPass {
  const writtenEpisodeIds = new Set<string>()
  const skip = options.skipHolderIds
  return {
    name: 'episode-fold',
    candidatePass: 'episode-fold',
    taskType: 'fold-episode-extraction',
    async calls(ctx: ExtractionContext, window: TranscriptWindow): Promise<PassCall[]> {
      if (window.kind !== 'stretch' || window.messages.length === 0) return []
      const present = [...ctx.cast.values()].filter(m => m.participantId && m.present)
      const holders = skip && skip.size > 0 ? present.filter(m => !skip.has(m.characterId)) : present
      if (holders.length < present.length) {
        logger.debug('[Memory] Episode pass skips holders that keep their episodes for this stretch', {
          chatId: ctx.chat.id,
          present: present.length,
          skipped: present.length - holders.length,
        })
      }
      if (holders.length === 0) return []
      // One call's episode goes to every holder, so it reads only what the
      // whole room heard: whispers are left out.
      const room = stretchHeardByRoom(window)
      if (room !== window) {
        logger.debug('[Memory] Left whispers out of the episode stretch', {
          chatId: ctx.chat.id,
          before: window.messages.length,
          after: room.messages.length,
        })
      }
      if (room.messages.length === 0) return []
      const lastStamped = [...room.messages].reverse().find(m => m.createdAt)
      const sourceMessageId = lastStamped?.id ?? room.messages[room.messages.length - 1]?.id ?? null
      return [{
        label: 'episode memory',
        holders,
        messages: buildEpisodeFoldMessages({ stretch: room.rendered, clock: clockAt(ctx, window.nowIso) }),
        parse: raw => {
          const drafts = parseEpisodeDrafts(raw, FOLD_EPISODE_CAP)
          return drafts.map(draft => ({
            holders,
            about: null,
            drafts: [draft],
            source: { messageId: sourceMessageId, createdAt: window.nowIso },
            anchors: { referenceIso: window.nowIso, fallbackIso: window.startIso },
          }))
        },
      }]
    },
    async afterBatch(ctx: ExtractionContext, window: TranscriptWindow, admitted: AdmittedCandidate[]): Promise<void> {
      if (window.kind !== 'stretch') return
      // Only an inserted row is this run's episode. A reinforce or absorb names
      // a row that already existed — perhaps one of the very fragments — and
      // must neither be counted a sibling episode nor have fragments linked to
      // it (review of PR 94).
      const episodes = admitted.filter(a => a.outcome.memory && admissionInserted(a.outcome))
      for (const a of episodes) writtenEpisodeIds.add(a.outcome.memory!.id)
      if (ctx.dryRun) return
      const windowMessageIds = window.messages.map(m => m.id)
      for (const a of episodes) {
        const memory = a.outcome.memory
        if (!memory) continue
        const characterId = a.candidate.subject.holderId
        try {
          await linkFragments(characterId, memory.id, memory.relatedMemoryIds ?? [], windowMessageIds, writtenEpisodeIds)
        } catch (error) {
          logger.warn('[Memory] Failed to link episode fragments', {
            chatId: ctx.chat.id,
            characterId,
            episodeId: memory.id,
            error: getErrorMessage(error),
          })
        }
      }
    },
  }
}
