/**
 * LLM Log Cleanup Job Handler
 *
 * Handles LLM_LOG_CLEANUP background jobs. Two tables in the LLM-logs
 * database are pruned here, each on its own retention:
 *
 *  - the LLM logs (`llm_logs`), on `llmLoggingSettings.retentionDays`, and
 *    only while LLM logging is switched on;
 *  - the characters' Log (`log_entries`), on `characterLog.retentionDays`,
 *    whether or not LLM logging is on. By default it keeps every line.
 *
 * Both are read here, when the job runs. A number in the payload is ignored:
 * earlier builds wrote what the scheduler had read, which can be out of date,
 * or the default after a failed read. When the LLM Logging settings cannot be
 * read, or are damaged, the job fails and deletes nothing.
 *
 * Runs in the forked job child: the two deletes are buffered writes the
 * parent applies, so their returned counts are not read for any decision.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { LLMLoggingSettingsSchema } from '@/lib/schemas/settings.types';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterLogSettings, getInstanceSettingsOrThrow } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';

/** The LLM Logging card's defaults (on, 30 days), for a row that lacks the field. */
const LLM_LOGGING_DEFAULTS = LLMLoggingSettingsSchema.parse({});

/**
 * Handle an LLM log cleanup job
 */
export async function handleLLMLogCleanup(job: BackgroundJob): Promise<void> {
  const repos = getRepositories();

  try {
    const chatSettings = await getInstanceSettingsOrThrow({ require: ['llmLoggingSettings'] });
    const loggingEnabled = chatSettings.llmLoggingSettings?.enabled ?? LLM_LOGGING_DEFAULTS.enabled;
    const llmRetentionDays =
      chatSettings.llmLoggingSettings?.retentionDays ?? LLM_LOGGING_DEFAULTS.retentionDays;
    const { retentionDays: logRetentionDays } = await getCharacterLogSettings();

    logger.debug('[LLMLogCleanup] Cleanup planned', {
      jobId: job.id,
      userId: SINGLE_USER_ID,
      llmRetentionDays,
      logRetentionDays,
      loggingEnabled,
    });

    if (logRetentionDays > 0) {
      await repos.logEntries.cleanupOldEntries(logRetentionDays);
      logger.debug('[LLMLogCleanup] Log entries pruned', {
        jobId: job.id,
        logRetentionDays,
      });
    } else {
      logger.debug('[LLMLogCleanup] Log entries kept (no Log retention)', { jobId: job.id });
    }

    if (llmRetentionDays > 0 && loggingEnabled) {
      await repos.llmLogs.cleanupOldLogs(llmRetentionDays);
      logger.debug('[LLMLogCleanup] LLM logs pruned', {
        jobId: job.id,
        userId: SINGLE_USER_ID,
        llmRetentionDays,
      });
    } else {
      logger.debug('[LLMLogCleanup] LLM logs kept', {
        jobId: job.id,
        reason: loggingEnabled ? 'no LLM log retention' : 'LLM logging is off',
      });
    }

    logger.info('[LLMLogCleanup] Cleanup completed', {
      jobId: job.id,
      userId: SINGLE_USER_ID,
      llmRetentionDays,
      logRetentionDays,
    });
  } catch (error) {
    logger.error('[LLMLogCleanup] Cleanup failed', {
      jobId: job.id,
      userId: SINGLE_USER_ID,
      error: getErrorMessage(error),
    });
    throw error;
  }
}
