/**
 * `admitConfirmedText`: one holder's memory of a text that needs no model (an
 * established fact, a scene close's item, an unmasking), admitted by a job.
 *
 * The text is settled and stored, so a holder that misses out is worth another
 * try. The answer says whether there is one: a job gives every holder its turn,
 * then throws if any `missed`, and the retry calls this for all of them again.
 *
 *  - `missed`: a passing embedding failure (`embeddingFailureKind`), or a read
 *    or an admission that failed. The same text may well be admitted later.
 *  - `dropped`: the text can never be embedded, nothing is set up to embed
 *    with, or the holder is gone, archived or damaged. Logged as a warning.
 *
 * Admission commits in the parent at once, outside the job, and the parent's
 * record of a job's admissions is in memory only. So the holder's own rows are
 * asked first whether an earlier attempt, or another job for the same line,
 * admitted the text ({@link admittedEarlier}).
 *
 * @module memory/admission/confirmed-text
 */

import type { Memory } from '@/lib/schemas/types'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { isInvalidRowError } from '@/lib/database/repository-errors'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { getErrorMessage } from '@/lib/error-utils'
import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { MemoryCandidateSchema, type MemoryCandidate, type MemoryCandidateInput, type ResolvedCandidateTime } from '../candidate'
import { isTextWithFootnotes } from '../reinforcement-footnotes'
import { admitPreparedCandidate, prepareCandidate, type AdmitOptions } from './admit'
import type { AdmissionOutcome } from './types'

const log = logger.child({ module: 'memory:admission:confirmed-text' })

/** The attempt that asks: what the job row says of it. */
export interface ConfirmedTextAttempt {
  id: string
  attempts: number
  /** When the job was queued. */
  createdAt: string
}

export type ConfirmedTextResult =
  | { kind: 'admitted'; memory: Memory; outcome: AdmissionOutcome }
  | { kind: 'already-admitted'; memory: Memory }
  | { kind: 'dropped'; reason: string }
  /** To be tried again. */
  | { kind: 'missed'; reason: string }

/**
 * The memory an earlier admission of this text left, or null.
 *
 *  - A row stamped with the same line and the same close, in these words, is
 *    that memory, whichever job wrote it.
 *  - On a retry, so is a row of these words that was written (for a text with
 *    no line) or counted since the job was queued. One that was counted on a
 *    row in other words is not found.
 */
async function admittedEarlier(candidate: MemoryCandidate, job: ConfirmedTextAttempt): Promise<Memory | null> {
  const { memories } = getRepositories()
  const { holderId, aboutId } = candidate.subject
  const { source, sourceMessageId, sceneCloseId } = candidate.provenance
  const sameWords = (m: Memory) =>
    isTextWithFootnotes(m.content, candidate.content) && (source !== 'MANUAL' || m.source === 'MANUAL')

  if (sourceMessageId) {
    const stamped = (await memories.findByCharacterAndSourceMessageIds(holderId, [sourceMessageId]))
      .find(m => sameWords(m) && (m.sceneCloseId ?? null) === (sceneCloseId ?? null))
    if (stamped) return stamped
  }
  if (job.attempts <= 1) return null
  // By id and with no limit: a row that a limit cut off would be counted twice.
  const ids = await memories.findIdsByContent(holderId, candidate.content, { hotOnly: false })
  return (await memories.findByIdsWithoutVectors(ids)).find(m => {
    const since = m.lastReinforcedAt ?? (sourceMessageId ? null : m.createdAt)
    return sameWords(m) && (m.aboutCharacterId ?? null) === (aboutId ?? null) && !!since && since >= job.createdAt
  }) ?? null
}

/** Admit one holder's memory of a confirmed text. Never throws. */
export async function admitConfirmedText(
  input: MemoryCandidateInput,
  resolved: ResolvedCandidateTime,
  job: ConfirmedTextAttempt,
  opts: Pick<AdmitOptions, 'searchPast'> = {},
): Promise<ConfirmedTextResult> {
  const context = {
    jobId: job.id,
    attempt: job.attempts,
    chatId: input.provenance.chatId ?? null,
    characterId: input.subject.holderId,
    pass: input.provenance.pass,
  }
  const dropped = (reason: string): ConfirmedTextResult => {
    log.warn('A confirmed text is not remembered by this character', { ...context, reason })
    return { kind: 'dropped', reason }
  }
  const missed = (reason: string): ConfirmedTextResult => {
    log.warn('A character missed a confirmed text for now', { ...context, reason })
    return { kind: 'missed', reason }
  }

  const parsed = MemoryCandidateSchema.safeParse(input)
  if (!parsed.success) return dropped(`not a memory: ${getErrorMessage(parsed.error)}`)
  const candidate = parsed.data
  const { holderId } = candidate.subject

  try {
    // Strict: a character that could not be read is not one that is gone.
    const holder = await withStrictRepositoryFailures(() => getRepositories().characters.findByIdRaw(holderId))
    if (!holder || holder.archivedAt) return dropped(holder ? 'the character is archived' : 'the character is gone')
  } catch (error) {
    // A damaged row reads the same on every attempt.
    return isInvalidRowError(error) ? dropped(getErrorMessage(error)) : missed(getErrorMessage(error))
  }

  try {
    const earlier = await withStrictRepositoryFailures(() => admittedEarlier(candidate, job))
    if (earlier) {
      log.debug('A confirmed text was admitted before', { ...context, memoryId: earlier.id })
      return { kind: 'already-admitted', memory: earlier }
    }

    const preparation = await prepareCandidate(candidate, resolved, { userId: SINGLE_USER_ID })
    if (preparation.kind === 'rejected') {
      const reason = preparation.outcome.trace.notes.at(-1) ?? 'the text is empty'
      return preparation.embeddingFailure === 'passing' ? missed(reason) : dropped(reason)
    }
    const outcome = await admitPreparedCandidate(preparation.prepared, { userId: SINGLE_USER_ID, ...opts })
    if (!outcome.memory) return dropped(outcome.action.kind === 'reject' ? outcome.action.reason : outcome.action.kind)
    log.debug('A confirmed text was admitted', { ...context, memoryId: outcome.memory.id, action: outcome.action.kind })
    return { kind: 'admitted', memory: outcome.memory, outcome }
  } catch (error) {
    return missed(getErrorMessage(error))
  }
}
