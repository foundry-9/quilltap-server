/**
 * The `other-fold` pass: what each character who spoke in a stretch took away
 * about the others, each thread stated once (memory consolidation, workstream
 * A). One multi-subject call per observer per stretch. Runs in the `fold` and
 * `hybrid` modes; the fold runner skips it in `turn`.
 *
 * The cap is `foldCandidatesPerSubject`, clamped by the output budget like the
 * turn cap, with the event slot the prompt promises honoured.
 *
 * An observer reads what its seat heard, from where its history begins
 * (#1103): the others it is asked about are the speakers of those lines, and
 * one that did not speak in them is not asked.
 *
 * @module memory/extraction/passes/other-fold
 */

import type { MessageEvent } from '@/lib/schemas/types'
import { parseOtherDraftsBySubject, passCap } from '../parse'
import { buildOtherFoldMessages } from '../prompts/other'
import { clockAt, type CastMember, type ExtractionContext } from '../context'
import type { ExtractionPass, PassCall } from '../run'
import { firstValidIso, historyCutOf, messagesSinceCut, stretchHeardBy, type TranscriptWindow } from '../window'
import { FOLD_MEMORY_KEYWORD } from '@/lib/memory/recall/tags'
import { logger } from '@/lib/logger'
import { subjectInputsFor, subjectPool } from './subjects'

/** The characters who spoke in a stretch, in order of first line, and each one's last message. */
export function stretchSpeakers(
  ctx: ExtractionContext,
  messages: ReadonlyArray<MessageEvent>,
): { speakers: CastMember[]; lastMessage: Map<string, MessageEvent> } {
  const byParticipant = new Map(
    [...ctx.cast.values()].filter(m => m.participantId).map(m => [m.participantId as string, m]),
  )
  const speakers: CastMember[] = []
  const lastMessage = new Map<string, MessageEvent>()
  for (const m of messages) {
    const member = m.participantId ? byParticipant.get(m.participantId) : undefined
    if (!member) continue
    if (!lastMessage.has(member.characterId)) speakers.push(member)
    lastMessage.set(member.characterId, m)
  }
  return { speakers, lastMessage }
}

export function otherFoldPass(): ExtractionPass {
  return {
    name: 'other-fold',
    candidatePass: 'other-fold',
    taskType: 'memory-extraction-other',
    async calls(ctx: ExtractionContext, window: TranscriptWindow): Promise<PassCall[]> {
      if (window.kind !== 'stretch' || window.messages.length === 0) return []
      const cap = passCap(ctx.settings.mode.foldCandidatesPerSubject, ctx.route.maxTokens)
      const { speakers } = stretchSpeakers(ctx, window.messages)

      const calls: PassCall[] = []
      for (const observer of speakers) {
        // Neither a whisper the observer was no party to, nor what was said
        // before its history begins, is theirs to remember.
        const historyCut = await historyCutOf(ctx, observer.characterId)
        const heard = stretchHeardBy(window, observer.participantId, historyCut)
        if (heard !== window) {
          logger.debug('[Memory] Cut a fold OTHER observer\'s stretch to what it heard', {
            chatId: ctx.chat.id,
            observerId: observer.characterId,
            historyCut,
            before: window.messages.length,
            after: heard?.messages.length ?? 0,
          })
        }
        if (!heard) continue
        // Its own last line since then; without one it did not speak here.
        const last = stretchSpeakers(ctx, messagesSinceCut(heard.messages, historyCut).since).lastMessage.get(observer.characterId)
        if (!last) continue
        const pool = subjectPool(ctx, stretchSpeakers(ctx, heard.messages).speakers)
        const subjects = await subjectInputsFor(ctx, observer, pool, heard.nowIso)
        if (subjects.length === 0) continue
        const sourceTime = firstValidIso(last.createdAt)
        calls.push({
          label: `fold OTHER memory ${observer.name} → ${subjects.length} subject(s)`,
          holders: [observer],
          logCharacterId: observer.characterId,
          messages: buildOtherFoldMessages({
            stretch: heard.rendered,
            observer: { name: observer.name, pronouns: observer.pronouns },
            subjects: subjects.map(s => s.input),
            cap,
            inAutonomousRoom: ctx.inAutonomousRoom,
            orienting: await ctx.orientingFor(observer.characterId),
            clock: clockAt(ctx, heard.nowIso),
          }),
          parse: (raw, notes) => {
            const { drafts: bySubject, whole } = parseOtherDraftsBySubject(raw, subjects.map(s => s.member.characterId), cap, notes)
            const batches = subjects.map(s => ({
              holders: [observer],
              about: s.member,
              // Marked, so an edit of the line it is stamped with leaves it be.
              drafts: (bySubject.get(s.member.characterId) ?? []).map(draft => ({
                ...draft,
                keywords: [...(draft.keywords ?? []).filter(k => k !== FOLD_MEMORY_KEYWORD), FOLD_MEMORY_KEYWORD],
              })),
              source: { messageId: last.id, createdAt: sourceTime },
              // An undated draft happened by the observer's last line here, the
              // time its row is stamped with — not the stretch's end (bug 238).
              anchors: { referenceIso: sourceTime ?? heard.nowIso, fallbackIso: sourceTime ?? heard.nowIso },
            }))
            return { batches, whole }
          },
        })
      }
      return calls
    },
  }
}
