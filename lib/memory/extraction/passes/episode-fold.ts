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
 * Holders who may read the same part of the stretch share one call. A character
 * that joined without the history reads from its join on, so it gets a call of
 * its own, or none when the whole stretch was spoken before it (#1103).
 *
 * The stretch waits for the rate limit only when every holder is at the hourly
 * cap, in whichever call. The chat has one episode cursor, so it cannot wait
 * for some holders alone: a capped one gets no episode of a stretch the others
 * have read, with a call of its own as in a shared one.
 *
 * @module memory/extraction/passes/episode-fold
 */

import { logger } from '@/lib/logger'
import { admissionInserted } from '../../admission'
import { linkFragments } from '../fragments'
import { parseEpisodeDrafts } from '../parse'
import { buildEpisodeFoldMessages, FOLD_EPISODE_CAP } from '../prompts/episode'
import { clockAt, type CastMember, type ExtractionContext } from '../context'
import type { AdmittedCandidate, ExtractionPass, PassCall } from '../run'
import { historyCutOf, messagesSinceCut, stretchHeardByRoom, stretchSinceCut, type StretchWindow, type TranscriptWindow } from '../window'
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

/** Holders who may read the same part of a stretch, and that part. */
interface EpisodeAudience {
  holders: CastMember[]
  part: StretchWindow
  sourceMessageId: string | null
}

/**
 * The holders grouped by the part of the stretch they may read, in cast order.
 * One with nothing in it since its history began is left out.
 */
async function episodeAudiences(
  ctx: ExtractionContext,
  holders: readonly CastMember[],
  room: StretchWindow,
): Promise<EpisodeAudience[]> {
  const audiences = new Map<string, EpisodeAudience>()
  const leftOut: string[] = []
  for (const holder of holders) {
    const cut = await historyCutOf(ctx, holder.characterId)
    const part = stretchSinceCut(room, cut)
    if (!part) {
      leftOut.push(holder.characterId)
      continue
    }
    // The same messages dated from another start are another part: a fact from
    // before one holder's cut may be an ordinary line to another.
    const key = [part.startIso, ...part.messages.map(m => m.id)].join(' ')
    const audience = audiences.get(key)
    if (audience) {
      audience.holders.push(holder)
      continue
    }
    const own = part === room ? room.messages : messagesSinceCut(part.messages, cut).since
    const last = own.findLast(m => m.createdAt) ?? own[own.length - 1]
    audiences.set(key, { holders: [holder], part, sourceMessageId: last?.id ?? null })
  }
  if (leftOut.length > 0 || audiences.size > 1) {
    logger.debug('[Memory] Episode stretch cut to where each holder\'s history begins', {
      chatId: ctx.chat.id,
      messages: room.messages.length,
      parts: [...audiences.values()].map(a => ({ holders: a.holders.length, messages: a.part.messages.length })),
      leftOut,
    })
  }
  return [...audiences.values()]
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
    defersWhenCapped: 'every-call',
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
      // A call's episode goes to several holders, so it reads only what the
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
      return (await episodeAudiences(ctx, holders, room)).map(({ holders: readers, part, sourceMessageId }) => ({
        label: 'episode memory',
        holders: readers,
        messages: buildEpisodeFoldMessages({ stretch: part.rendered, clock: clockAt(ctx, part.nowIso) }),
        parse: (raw, notes) => {
          const { drafts, whole } = parseEpisodeDrafts(raw, FOLD_EPISODE_CAP, notes)
          const batches = drafts.map(draft => ({
            holders: readers,
            about: null,
            drafts: [draft],
            source: { messageId: sourceMessageId, createdAt: part.nowIso },
            anchors: { referenceIso: part.nowIso, fallbackIso: part.startIso },
          }))
          return { batches, whole }
        },
      }))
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
