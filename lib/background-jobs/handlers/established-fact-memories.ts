/**
 * Established Fact Memories Job Handler
 *
 * A machine-delivered established fact (the Salon's Deus Ex Machina tab) is a
 * Host row with no speaker: there is nothing for LLM extraction to interpret,
 * and every Staff row is skipped by it anyway. So each one is admitted
 * deterministically, verbatim, as one MANUAL memory per LLM seat that is not
 * removed — absent and silent seats included, because everybody knows it.
 *
 * `source: 'MANUAL'` because the operator wrote it: it never folds into an
 * extracted row, and a chat wipe (`retireChatMemories`, `keep: 'manual'`)
 * spares it. Admission runs in the parent over the `admitMemory` host-RPC, as
 * for every memory a job forms. One seat's failure never stops the others.
 * What it means is `admitConfirmedText`'s to say: a memory that can never be
 * formed is dropped with a `warn`; one that missed out for a reason that may
 * pass (the embedding provider down, a read that failed) makes the job throw
 * once every seat has had its try, and the retry admits the ones missing.
 *
 * Design of record: docs/developer/features/complete/deus-ex-machina.md.
 */

import { type BackgroundJob, type MessageEvent } from '@/lib/schemas/types';
import { drewOnClosedFile } from '@/lib/schemas/chat.types';
import { admitConfirmedText } from '@/lib/memory/admission';
import type { MemoryCandidateInput } from '@/lib/memory/candidate';
import { isEstablishedFactAnnouncement } from '@/lib/chat/established-fact';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import type { EstablishedFactMemoriesPayload } from '../queue-service';

/** Importance of an established-fact memory: settled truth the operator vouched for. */
export const ESTABLISHED_FACT_MEMORY_IMPORTANCE = 0.8;

/** The candidate a seat's character admits for one fact. Exported for tests. */
export function establishedFactCandidate(input: {
  fact: string;
  holderId: string;
  chatId: string;
  projectId: string | null;
  messageId: string;
  createdAt?: string | null;
}): MemoryCandidateInput {
  const anchor = input.createdAt ? Date.parse(input.createdAt) : NaN;
  return {
    content: input.fact,
    summary: input.fact,
    keywords: [],
    targeting: { temporal: 'present', scope: 'wide', context: 'information' },
    importance: ESTABLISHED_FACT_MEMORY_IMPORTANCE,
    kind: 'semantic',
    when: null,
    entities: [],
    tags: [],
    subject: { holderId: input.holderId, aboutId: null },
    provenance: {
      source: 'MANUAL',
      witnessedContext: 'manual',
      chatId: input.chatId,
      projectId: input.projectId,
      sourceMessageId: input.messageId,
      anchorTimeMs: Number.isFinite(anchor) ? anchor : Date.now(),
      pass: 'established-fact',
    },
  };
}

export async function handleEstablishedFactMemories(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as EstablishedFactMemoriesPayload;
  const repos = getRepositories();

  // Strict: a chat or a transcript that could not be read is not one that is gone.
  const chat = await withStrictRepositoryFailures(() => repos.chats.findById(payload.chatId));
  if (!chat) {
    logger.warn('[EstablishedFactMemories] Chat not found; skipping', { jobId: job.id, chatId: payload.chatId });
    return;
  }

  const messages = await withStrictRepositoryFailures(() => repos.chats.getMessages(payload.chatId));
  const message = messages.find(
    (m): m is MessageEvent => m.type === 'message' && m.id === payload.messageId,
  );
  if (!message || !isEstablishedFactAnnouncement(message)) {
    // Deleted before the job ran, or not a fact row at all: nothing to know.
    logger.warn('[EstablishedFactMemories] Fact message not found; skipping', {
      jobId: job.id,
      chatId: payload.chatId,
      messageId: payload.messageId,
    });
    return;
  }
  const fact = message.content.trim();
  if (!fact) return;
  if (drewOnClosedFile(message)) {
    logger.debug('[EstablishedFactMemories] The fact drew on a file closed to embedding; no memory is made of it', {
      jobId: job.id, chatId: payload.chatId, messageId: message.id,
    });
    return;
  }

  // Every LLM seat that is not removed. Absent and silent seats know it too;
  // a user-controlled seat is the operator's, and forms no memory here.
  const seats = chat.participants.filter(
    p => p.type === 'CHARACTER' && p.controlledBy !== 'user' && p.status !== 'removed' && !!p.characterId,
  );

  const tally = { 'admitted': 0, 'already-admitted': 0, 'dropped': 0, 'missed': 0 };
  let lastReason = '';
  for (const seat of seats) {
    const result = await admitConfirmedText(
      establishedFactCandidate({
        fact,
        holderId: seat.characterId as string,
        chatId: payload.chatId,
        projectId: chat.projectId ?? null,
        messageId: message.id,
        createdAt: message.createdAt,
      }),
      { occurredAt: null, narrativeTime: null },
      job,
    );
    tally[result.kind]++;
    if (result.kind === 'missed') lastReason = result.reason;
  }

  logger.info('[EstablishedFactMemories] Established fact offered to the cast', {
    jobId: job.id,
    chatId: payload.chatId,
    messageId: message.id,
    seats: seats.length,
    ...tally,
  });
  if (tally.missed > 0) {
    throw new Error(`An established fact was not saved as a memory for ${tally.missed} of ${seats.length} characters: ${lastReason}`);
  }
}
