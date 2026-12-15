/**
 * The daily tick's history step: one HISTORY_SWEEP job for each history that
 * has its sweep on and at least one source chat with unread lines past the
 * two-hour quiet wait. A history with a sweep (or a continuation of one)
 * already queued or running is skipped. The model calls run in the job child.
 */

import { logger } from '@/lib/logger';
import { findHistoriesDueForSweep } from '@/lib/history/sweep';
import { enqueueHistorySweep, isHistorySweepInFlight } from '../queue-service';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'maintenance.history-sweeps' });

export interface HistorySweepTickSummary {
  enqueued: number;
  alreadyRunning: number;
}

export async function enqueueDueHistorySweeps(nowMs: number = Date.now()): Promise<HistorySweepTickSummary> {
  const due = await findHistoriesDueForSweep(nowMs);
  let enqueued = 0;
  let alreadyRunning = 0;
  for (const history of due) {
    try {
      if (await isHistorySweepInFlight(history.id)) {
        alreadyRunning++;
        moduleLogger.debug('A sweep is already queued or running for this history', { historyId: history.id });
        continue;
      }
      await enqueueHistorySweep({ historyId: history.id });
      enqueued++;
    } catch (error) {
      moduleLogger.warn('Failed to enqueue a history sweep', { historyId: history.id, error: getErrorMessage(error) });
    }
  }
  moduleLogger.debug('History sweep step done', { due: due.length, enqueued, alreadyRunning });
  return { enqueued, alreadyRunning };
}
