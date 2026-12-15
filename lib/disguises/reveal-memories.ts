/**
 * A reveal becomes a memory.
 *
 * When a disguise is taken off "before their very eyes", and when a seat is
 * let in on one privately, each seat that learns the truth admits one memory
 * about the wearer — "P, met on <date>, was W in disguise" — so it knows it
 * in the next conversation too. Admitted deterministically, verbatim, as
 * `MANUAL` (the operator made it so), through the same admission the
 * established-fact memories use. Earlier memories about "P" are left as they
 * were written.
 *
 * Runs in the parent (the wear operations are an HTTP request). One seat's
 * failure is a `warn` and never stops the others; nothing here throws.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Memory").
 *
 * @module disguises/reveal-memories
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { admitCandidate } from '@/lib/memory/admission'
import { MemoryCandidateSchema, type MemoryCandidateInput } from '@/lib/memory/candidate'
import { memoryDateStamp } from '@/lib/memory/time/clock'
import type { RepositoryContainer } from '@/lib/repositories/factory'

/** Importance of a learned unmasking: a settled fact about someone the holder knows. */
export const DISGUISE_REVEAL_MEMORY_IMPORTANCE = 0.75

/** The sentence the holder remembers. Pure. */
export function revealMemoryText(input: { disguiseName: string; wearerName: string; metOn: string | null }): string {
  const met = input.metOn ? `, met on ${input.metOn},` : ''
  return `${input.disguiseName}${met} was ${input.wearerName} in disguise.`
}

/** The candidate one holder admits. Exported for tests. */
export function revealMemoryCandidate(input: {
  text: string
  holderId: string
  wearerId: string
  chatId: string
  projectId: string | null
}): MemoryCandidateInput {
  return {
    content: input.text,
    summary: input.text,
    keywords: [],
    targeting: { temporal: 'present', scope: 'wide', context: 'information' },
    importance: DISGUISE_REVEAL_MEMORY_IMPORTANCE,
    kind: 'semantic',
    when: null,
    entities: [],
    tags: [],
    subject: { holderId: input.holderId, aboutId: input.wearerId },
    provenance: {
      source: 'MANUAL',
      witnessedContext: 'manual',
      chatId: input.chatId,
      projectId: input.projectId,
      sourceMessageId: null,
      anchorTimeMs: Date.now(),
      pass: 'established-fact',
    },
  }
}

/**
 * Admit the unmasking for each learning seat (by its real character). The
 * wearer and user-controlled seats are skipped: the operator's seat forms no
 * memories here, and the wearer always knew.
 */
export async function admitRevealMemories(
  repos: Pick<RepositoryContainer, 'characters'>,
  input: {
    userId: string
    chatId: string
    projectId: string | null
    wearerId: string
    wearerName: string
    disguiseName: string
    /** When the disguise was first met (the wearing's start), for the date in the sentence. */
    metAt: string | null
    learners: ReadonlyArray<{ participantId: string; characterId: string; controlledBy?: string | null }>
  },
): Promise<number> {
  const metOn = input.metAt && !input.metAt.startsWith('1970-') ? memoryDateStamp(input.metAt) : null
  const text = revealMemoryText({ disguiseName: input.disguiseName, wearerName: input.wearerName, metOn })
  let admitted = 0
  for (const seat of input.learners) {
    if (seat.controlledBy === 'user' || seat.characterId === input.wearerId) continue
    try {
      const character = await repos.characters.findByIdRaw(seat.characterId)
      if (!character || character.archivedAt) continue
      const candidate = MemoryCandidateSchema.parse(revealMemoryCandidate({
        text,
        holderId: seat.characterId,
        wearerId: input.wearerId,
        chatId: input.chatId,
        projectId: input.projectId,
      }))
      const outcome = await admitCandidate(candidate, { occurredAt: null, narrativeTime: null }, { userId: input.userId })
      if (outcome.memory) admitted++
      logger.debug('[Disguises] Learning seat admitted the unmasking', {
        context: 'disguises',
        chatId: input.chatId,
        participantId: seat.participantId,
        admitted: !!outcome.memory,
      })
    } catch (error) {
      logger.warn('[Disguises] Could not admit the unmasking for a seat', {
        context: 'disguises',
        chatId: input.chatId,
        participantId: seat.participantId,
        error: getErrorMessage(error),
      })
    }
  }
  return admitted
}
