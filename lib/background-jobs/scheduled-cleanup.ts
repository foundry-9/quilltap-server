/**
 * Scheduled LLM Log Cleanup
 *
 * Provides functions to schedule and manage periodic cleanup of the LLM logs
 * and the characters' Log, each on its own retention.
 * This module can be used to set up background cleanup jobs that run on a schedule.
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterLogSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';
import { enqueueLLMLogCleanup, type LLMLogCleanupPayload } from './queue-service';
import { createIntervalScheduler } from './interval-scheduler';

const moduleLogger = logger.child({ module: 'scheduled-cleanup' });

/** Default interval: run daily (24 hours) */
const DEFAULT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const scheduler = createIntervalScheduler({
  key: 'jobs.cleanupScheduler',
  run: runScheduledCleanup,
  // Run cleanup immediately on startup
  startup: {},
});

/**
 * Schedule automatic LLM log cleanup to run periodically
 * @param intervalMs - How often to run cleanup (default: 24 hours)
 */
export function scheduleCleanup(intervalMs: number = DEFAULT_CLEANUP_INTERVAL_MS): void {
  scheduler.start(intervalMs);
}

/**
 * Stop the cleanup scheduler
 */
export function stopCleanupScheduler(): void {
  scheduler.stop();
}

/**
 * Check if the cleanup scheduler is running
 */
export function isCleanupSchedulerRunning(): boolean {
  return scheduler.isRunning();
}

/**
 * Run cleanup for this instance, if its settings keep the LLM logs or the
 * characters' Log for a limited time. Called automatically on the schedule,
 * or manually.
 *
 * Two retentions, read separately and carried separately in the job:
 *  - the LLM logs' (`llmLoggingSettings.retentionDays`), only while LLM
 *    logging is on;
 *  - the Log's (`characterLog.retentionDays`, default 0 = keep every line),
 *    whether or not LLM logging is on.
 * One job is enqueued when either is set.
 *
 * Reads the instance's settings through the one door
 * (`chatSettings.findForInstance`), never the whole table: the cleanup job
 * deletes by age with no user filter, so a stale row for a retired user id
 * would otherwise shorten the retention the operator chose.
 */
export async function runScheduledCleanup(): Promise<{ usersProcessed: number; jobsEnqueued: number }> {
  moduleLogger.info('Starting scheduled LLM log cleanup');

  try {
    const repos = getRepositories();
    const settings = await repos.chatSettings.findForInstance();
    const characterLog = await getCharacterLogSettings();

    let usersProcessed = 0;
    let jobsEnqueued = 0;

    const logging = settings?.llmLoggingSettings;
    const llmRetentionDays =
      logging?.enabled && logging.retentionDays > 0 ? logging.retentionDays : undefined;
    const logRetentionDays = characterLog.retentionDays > 0 ? characterLog.retentionDays : undefined;

    moduleLogger.debug('Cleanup retentions read', {
      hasSettings: settings !== null,
      loggingEnabled: logging?.enabled ?? null,
      llmLoggingRetentionDays: logging?.retentionDays ?? null,
      characterLogRetentionDays: characterLog.retentionDays,
    });

    if (llmRetentionDays !== undefined || logRetentionDays !== undefined) {
      const userId = settings?.userId ?? SINGLE_USER_ID;
      const payload: LLMLogCleanupPayload = { userId };
      if (llmRetentionDays !== undefined) payload.llmRetentionDays = llmRetentionDays;
      if (logRetentionDays !== undefined) payload.logRetentionDays = logRetentionDays;
      try {
        await enqueueLLMLogCleanup(userId, payload);
        jobsEnqueued++;
        usersProcessed++;
      } catch (error) {
        moduleLogger.warn('Failed to enqueue cleanup job for user', {
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } else {
      moduleLogger.debug('No LLM log or Log cleanup to schedule');
    }

    moduleLogger.info('Scheduled cleanup completed', {
      usersProcessed,
      jobsEnqueued,
      totalUsers: settings ? 1 : 0,
    });

    return { usersProcessed, jobsEnqueued };
  } catch (error) {
    moduleLogger.error('Scheduled cleanup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Manually trigger cleanup for a specific user. With an override, both the
 * LLM logs and the Log are pruned on it (the LLM logs only while logging is
 * on); without one, the job reads both retentions from settings.
 */
export async function triggerUserCleanup(userId: string, retentionDayOverride?: number): Promise<string> {
  moduleLogger.info('Triggering manual cleanup for user', { userId, retentionDayOverride });

  const payload: LLMLogCleanupPayload = { userId };
  if (retentionDayOverride !== undefined) {
    payload.llmRetentionDays = retentionDayOverride;
    payload.logRetentionDays = retentionDayOverride;
  }
  return enqueueLLMLogCleanup(userId, payload);
}
