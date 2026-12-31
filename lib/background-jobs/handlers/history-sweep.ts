/**
 * HISTORY_SWEEP job handler.
 *
 * Reads what is new in one history's source chats and files an entry by the
 * history's rubric (`lib/history/sweep.ts`). A job drafts a bounded number of
 * slices; when more remain it queues its own continuation, numbered so the
 * running job does not absorb it. A store that cannot take a write, or a
 * rubric that cannot be read, fails the job with the reason, and no cursor moves.
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import { runHistorySweep } from '@/lib/history/sweep';
import { enqueueHistorySweep, type HistorySweepPayload } from '../queue-service';
import { createServiceLogger } from '@/lib/logging/create-logger';

const logger = createServiceLogger('HistorySweepHandler');

/** How many continuations one sweep may chain before it waits for the next tick. */
const MAX_CONTINUATIONS = 20;

export async function handleHistorySweep(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as HistorySweepPayload;
  logger.debug('History sweep starting', {
    jobId: job.id,
    historyId: payload.historyId,
    ignoreWait: !!payload.ignoreWait,
    continuation: payload.continuation ?? 0,
  });

  const result = await runHistorySweep({ historyId: payload.historyId, ignoreWait: payload.ignoreWait });

  if (result.more) {
    const next = (payload.continuation ?? 0) + 1;
    if (next > MAX_CONTINUATIONS) {
      logger.info('History sweep reached its continuation limit; the next tick picks up the rest', {
        historyId: payload.historyId,
        continuation: next - 1,
      });
      return;
    }
    await enqueueHistorySweep({ historyId: payload.historyId, ignoreWait: payload.ignoreWait, continuation: next });
    logger.debug('History sweep continues itself', { historyId: payload.historyId, continuation: next });
  }
}
