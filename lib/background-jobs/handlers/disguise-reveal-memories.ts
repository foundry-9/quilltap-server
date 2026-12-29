/**
 * Disguise Reveal Memories Job Handler
 *
 * Each character that learned who was under a disguise admits one MANUAL
 * memory of it, verbatim (`lib/disguises/reveal-memories.ts` words it). It is a
 * job because a memory is admitted only with its vector, and the embedding
 * provider may be down when the disguise comes off.
 *
 * One learner's failure never stops the others, and `admitConfirmedText` says
 * what it means: a memory that can never be formed is dropped, and one that
 * missed out for a reason that may pass makes the job throw once every learner
 * has had its try. The retry admits the ones missing.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Memory").
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { revealMemoryCandidate } from '@/lib/disguises/reveal-memories';
import { logger } from '@/lib/logger';
import { admitConfirmedText } from '@/lib/memory/admission';
import { getRepositories } from '@/lib/repositories/factory';
import type { DisguiseRevealMemoriesPayload } from '../queue-service';

const NO_TIME = { occurredAt: null, narrativeTime: null };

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
    const result = await admitConfirmedText(
      revealMemoryCandidate({
        text: payload.text,
        holderId,
        wearerId: payload.wearerId,
        chatId: payload.chatId,
        projectId: chat.projectId ?? null,
        learnedAtMs: Date.parse(job.createdAt),
      }),
      NO_TIME,
      job,
    );
    tally[result.kind]++;
    if (result.kind === 'missed') lastReason = result.reason;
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
