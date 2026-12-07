/**
 * LLM Log Cleanup Job Handler
 *
 * Handles LLM_LOG_CLEANUP background jobs. Two tables in the LLM-logs
 * database are pruned here, each on its own retention:
 *
 *  - the LLM logs (`llm_logs`), on `llmRetentionDays`, and only while LLM
 *    logging is switched on;
 *  - the characters' Log (`log_entries`), on `logRetentionDays`, whether or
 *    not LLM logging is on. Its retention is its own instance setting
 *    (`characterLog`), and by default it keeps every line.
 *
 * Runs in the forked job child: the two deletes are buffered writes the
 * parent applies, so their returned counts are not read for any decision.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { LLMLoggingSettingsSchema } from '@/lib/schemas/settings.types';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterLogSettings } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import type { LLMLogCleanupPayload } from '../queue-service';

export type { LLMLogCleanupPayload };

/** The LLM Logging card's defaults (on, 30 days), for a row that lacks the field. */
const LLM_LOGGING_DEFAULTS = LLMLoggingSettingsSchema.parse({});

interface CleanupPlan {
  /** Days to keep LLM logs; 0 = keep them. */
  llmRetentionDays: number;
  /** Days to keep Log lines; 0 = keep them. */
  logRetentionDays: number;
  /** Where the numbers came from, for the debug log. */
  source: 'payload' | 'legacy-payload' | 'settings';
}

/**
 * Work out what to prune from the payload, reading settings only when the
 * payload names no retention at all.
 */
async function planCleanup(
  payload: LLMLogCleanupPayload,
  llmLoggingRetentionDays: number,
): Promise<CleanupPlan> {
  if (payload.llmRetentionDays !== undefined || payload.logRetentionDays !== undefined) {
    return {
      llmRetentionDays: payload.llmRetentionDays ?? 0,
      logRetentionDays: payload.logRetentionDays ?? 0,
      source: 'payload',
    };
  }
  if (payload.retentionDays !== undefined) {
    // A job queued before 4.17 carried one number for both tables. It now
    // governs the LLM logs only; the Log keeps its lines.
    return { llmRetentionDays: payload.retentionDays, logRetentionDays: 0, source: 'legacy-payload' };
  }
  const characterLog = await getCharacterLogSettings();
  return {
    llmRetentionDays: llmLoggingRetentionDays,
    logRetentionDays: characterLog.retentionDays,
    source: 'settings',
  };
}

/**
 * Handle an LLM log cleanup job
 */
export async function handleLLMLogCleanup(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as LLMLogCleanupPayload;
  const repos = getRepositories();

  try {
    const chatSettings = await repos.chatSettings.findByUserId(job.userId);
    const loggingEnabled = chatSettings?.llmLoggingSettings?.enabled ?? LLM_LOGGING_DEFAULTS.enabled;
    // With no settings row at all there is nothing to read the LLM logs' days from.
    const settingsLlmRetentionDays = chatSettings
      ? chatSettings.llmLoggingSettings?.retentionDays ?? LLM_LOGGING_DEFAULTS.retentionDays
      : 0;
    const plan = await planCleanup(payload, settingsLlmRetentionDays);

    logger.debug('[LLMLogCleanup] Cleanup planned', {
      jobId: job.id,
      userId: job.userId,
      source: plan.source,
      llmRetentionDays: plan.llmRetentionDays,
      logRetentionDays: plan.logRetentionDays,
      loggingEnabled,
      hasChatSettings: chatSettings !== null,
    });

    if (plan.logRetentionDays > 0) {
      await repos.logEntries.cleanupOldEntries(plan.logRetentionDays);
      logger.debug('[LLMLogCleanup] Log entries pruned', {
        jobId: job.id,
        logRetentionDays: plan.logRetentionDays,
      });
    } else {
      logger.debug('[LLMLogCleanup] Log entries kept (no Log retention)', { jobId: job.id });
    }

    if (plan.llmRetentionDays > 0 && loggingEnabled) {
      await repos.llmLogs.cleanupOldLogs(job.userId, plan.llmRetentionDays);
      logger.debug('[LLMLogCleanup] LLM logs pruned', {
        jobId: job.id,
        userId: job.userId,
        llmRetentionDays: plan.llmRetentionDays,
      });
    } else {
      logger.debug('[LLMLogCleanup] LLM logs kept', {
        jobId: job.id,
        reason: loggingEnabled ? 'no LLM log retention' : 'LLM logging is off',
      });
    }

    logger.info('[LLMLogCleanup] Cleanup completed', {
      jobId: job.id,
      userId: job.userId,
      llmRetentionDays: plan.llmRetentionDays,
      logRetentionDays: plan.logRetentionDays,
    });
  } catch (error) {
    logger.error('[LLMLogCleanup] Cleanup failed', {
      jobId: job.id,
      userId: job.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
