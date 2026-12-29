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
 * This module words the memory and says who forms it. The change of face does
 * not wait for it: `queueRevealMemories`
 * (`lib/services/host-notifications/disguise-announcements.ts`) queues a
 * `DISGUISE_REVEAL_MEMORIES` job, which admits it and tries again when the
 * embedding provider is down.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Memory").
 *
 * @module disguises/reveal-memories
 */

import type { MemoryCandidateInput } from '@/lib/memory/candidate'
import { memoryDateStamp } from '@/lib/memory/time/clock'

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
  /** When it was learned. */
  learnedAtMs: number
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
      anchorTimeMs: input.learnedAtMs,
      pass: 'established-fact',
    },
  }
}

/** What the job that admits an unmasking needs: who learned what, and about whom. */
export interface RevealMemoryRequest {
  chatId: string
  wearerId: string
  /** The sentence, written once, so that every attempt admits the same words. */
  text: string
  /** The characters that learned it, each once. */
  learnerIds: string[]
}

/**
 * The request for one unmasking, or null when nobody forms a memory of it. The
 * wearer and user-controlled seats are left out: the operator's seat forms no
 * memories here, and the wearer always knew. A character with two seats learns
 * it once. Pure.
 */
export function revealMemoryRequest(input: {
  chatId: string
  wearerId: string
  wearerName: string
  disguiseName: string
  /** When the disguise was first met (the wearing's start), for the date in the sentence. */
  metAt: string | null
  learners: ReadonlyArray<{ characterId: string; controlledBy?: string | null }>
}): RevealMemoryRequest | null {
  const learnerIds = [...new Set(
    input.learners
      .filter((seat) => seat.controlledBy !== 'user' && seat.characterId !== input.wearerId)
      .map((seat) => seat.characterId),
  )]
  if (learnerIds.length === 0) return null
  const metOn = input.metAt && !input.metAt.startsWith('1970-') ? memoryDateStamp(input.metAt) : null
  return {
    chatId: input.chatId,
    wearerId: input.wearerId,
    text: revealMemoryText({ disguiseName: input.disguiseName, wearerName: input.wearerName, metOn }),
    learnerIds,
  }
}
