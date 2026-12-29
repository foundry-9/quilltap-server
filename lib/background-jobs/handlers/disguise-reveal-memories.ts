/**
 * Disguise Reveal Memories Job Handler
 *
 * Each character that learned who was under a disguise admits one MANUAL
 * memory of it, verbatim (`lib/disguises/reveal-memories.ts` words it). It is a
 * job because a memory is admitted only with its vector, and the embedding
 * provider may be down when the disguise comes off.
 *
 * One learner's failure never stops the others. What a failure means is asked
 * of `embeddingFailureKind`, through `prepareCandidate`:
 *
 *  - passing (an outage), or a read or an admission that failed: the job throws
 *    once every learner has had its try, and the retry admits the ones missing;
 *  - permanent, or nothing set up to embed with: that memory is dropped with a
 *    warning.
 *
 * Admission commits in the parent at once, outside the job. The parent answers
 * a repeated admission of one job from memory, which a restart of the server
 * empties, so a retry also looks for the memory itself.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Memory").
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { revealMemoryCandidate } from '@/lib/disguises/reveal-memories';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { admitPreparedCandidate, prepareCandidate } from '@/lib/memory/admission';
import { MemoryCandidateSchema } from '@/lib/memory/candidate';
import { getRepositories } from '@/lib/repositories/factory';
import type { DisguiseRevealMemoriesPayload } from '../queue-service';

const NO_TIME = { occurredAt: null, narrativeTime: null };

/** `missed` holds the reason, and is tried again. */
type LearnerResult = { kind: 'admitted' | 'already-admitted' | 'dropped' } | { kind: 'missed'; reason: string };

/** Whether an earlier attempt of this job admitted the memory: it was written, or counted, since the job was queued. */
async function admittedEarlier(job: BackgroundJob, payload: DisguiseRevealMemoriesPayload, holderId: string): Promise<boolean> {
  if (job.attempts <= 1) return false;
  const found = await withStrictRepositoryFailures(() =>
    getRepositories().memories.searchByContentAboutCharacter(holderId, payload.wearerId, payload.text));
  return found.some(m => m.source === 'MANUAL' && (m.lastReinforcedAt ?? m.createdAt) >= job.createdAt);
}

async function admitFor(
  job: BackgroundJob,
  payload: DisguiseRevealMemoriesPayload,
  holderId: string,
  projectId: string | null,
): Promise<LearnerResult> {
  const context = { jobId: job.id, chatId: payload.chatId, characterId: holderId };

  // Strict: a character that could not be read is not one that is gone.
  const character = await withStrictRepositoryFailures(() => getRepositories().characters.findByIdRaw(holderId));
  if (!character || character.archivedAt) {
    logger.info('[DisguiseRevealMemories] The character is gone or archived; no memory formed', context);
    return { kind: 'dropped' };
  }
  if (await admittedEarlier(job, payload, holderId)) {
    logger.debug('[DisguiseRevealMemories] An earlier attempt admitted it', context);
    return { kind: 'already-admitted' };
  }

  const candidate = MemoryCandidateSchema.parse(revealMemoryCandidate({
    text: payload.text,
    holderId,
    wearerId: payload.wearerId,
    chatId: payload.chatId,
    projectId,
    learnedAtMs: Date.parse(job.createdAt),
  }));
  const preparation = await prepareCandidate(candidate, NO_TIME, { userId: SINGLE_USER_ID });
  if (preparation.kind === 'rejected') {
    const reason = preparation.outcome.trace.notes.at(-1) ?? 'no reason given';
    if (preparation.embeddingFailure === 'passing') return { kind: 'missed', reason };
    logger.warn('[DisguiseRevealMemories] The memory cannot be embedded and is dropped', {
      ...context,
      failure: preparation.embeddingFailure,
      reason,
    });
    return { kind: 'dropped' };
  }

  const outcome = await admitPreparedCandidate(preparation.prepared, { userId: SINGLE_USER_ID });
  logger.debug('[DisguiseRevealMemories] Admission answered', {
    ...context,
    action: outcome.action.kind,
    memoryId: outcome.memory?.id ?? null,
  });
  return { kind: outcome.memory ? 'admitted' : 'dropped' };
}

export async function handleDisguiseRevealMemories(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as DisguiseRevealMemoriesPayload;

  const chat = await withStrictRepositoryFailures(() => getRepositories().chats.findById(payload.chatId));
  if (!chat) {
    logger.info('[DisguiseRevealMemories] The chat is gone; no memories formed', { jobId: job.id, chatId: payload.chatId });
    return;
  }

  const tally = { 'admitted': 0, 'already-admitted': 0, 'dropped': 0, 'missed': 0 };
  let lastReason = '';
  for (const holderId of payload.learnerIds) {
    let result: LearnerResult;
    try {
      result = await admitFor(job, payload, holderId, chat.projectId ?? null);
    } catch (error) {
      result = { kind: 'missed', reason: getErrorMessage(error) };
    }
    tally[result.kind]++;
    if (result.kind === 'missed') {
      lastReason = result.reason;
      logger.warn('[DisguiseRevealMemories] A character missed the memory for now', {
        jobId: job.id,
        chatId: payload.chatId,
        characterId: holderId,
        attempt: job.attempts,
        maxAttempts: job.maxAttempts,
        reason: result.reason,
      });
    }
  }

  logger.info('[DisguiseRevealMemories] Unmasking offered to those who learned it', {
    jobId: job.id,
    chatId: payload.chatId,
    learners: payload.learnerIds.length,
    ...tally,
  });
  if (tally.missed > 0) {
    throw new Error(
      `The memory of an unmasking was not saved for ${tally.missed} of ${payload.learnerIds.length} characters: ${lastReason}`,
    );
  }
}
