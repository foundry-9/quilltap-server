/**
 * Scheduled Danger Classification Scan
 *
 * Runs on startup (and periodically) to find all unclassified chats and
 * enqueue danger classification jobs for them. Ensures every chat eventually
 * gets classified, including legacy chats created before the feature existed.
 *
 * Opt-in: each run sweeps only when the instance's Concierge is on duty with
 * the summary classifier switched on (`conciergeSettings.enabled` and
 * `preScreen.summaryClassification`). The interval always runs and each run
 * reads the setting afresh, so switching the classifier on takes effect at the
 * next run, not the next restart.
 *
 * Decision tree per unclassified chat:
 * - Has contextSummary or scenarioText → enqueue CHAT_DANGER_CLASSIFICATION directly
 * - Neither, messageCount > 50 → enqueue CONTEXT_SUMMARY (chaining handles classification)
 * - Neither, messageCount <= 50 → enqueue CHAT_DANGER_CLASSIFICATION (handler uses raw messages)
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { isModerationExemptChatType } from '@/lib/schemas/chat.types';
import { readConciergeSettings } from '@/lib/services/dangerous-content/resolver.service';
import type { ChatSettings } from '@/lib/schemas/types';
import { isClassifierOnDuty } from '@/lib/services/dangerous-content/chat-override';
import { enqueueChatDangerClassification, enqueueContextSummary } from './queue-service';
import { createIntervalScheduler } from './interval-scheduler';

const logger = createServiceLogger('ScheduledDangerScan');

/** Default interval: run every 10 minutes */
const DEFAULT_SCAN_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Whether the instance has asked for the summary classifier and its sweep:
 * the Concierge on duty, and the summary classifier opted in. Per-chat state
 * (Moderated only) is checked chat by chat below.
 */
function wantsSummaryClassification(settings: Pick<ChatSettings, 'conciergeSettings'>): boolean {
  const concierge = readConciergeSettings(settings);
  return concierge.enabled && concierge.preScreen.summaryClassification;
}

const scheduler = createIntervalScheduler({
  key: 'jobs.dangerScanScheduler',
  run: runScheduledDangerScan,
  startup: {},
});

/**
 * Start the periodic danger scan, with a first run at once. Always starts:
 * whether a run sweeps anything is decided by the run, from the settings as
 * they are then. Returns a promise because start-up awaits it.
 * @param intervalMs - How often to run the scan (default: 10 minutes)
 */
export function scheduleDangerScan(intervalMs: number = DEFAULT_SCAN_INTERVAL_MS): Promise<void> {
  scheduler.start(intervalMs);
  return Promise.resolve();
}

/**
 * Stop the danger scan scheduler
 */
export function stopDangerScanScheduler(): void {
  scheduler.stop();
}

/**
 * Check if the danger scan scheduler is running
 */
export function isDangerScanSchedulerRunning(): boolean {
  return scheduler.isRunning();
}

/**
 * Run the danger scan: find all unclassified chats and enqueue classification jobs.
 * This is called automatically on the schedule, or can be called manually.
 */
export async function runScheduledDangerScan(): Promise<{ usersProcessed: number; chatsEnqueued: number }> {
  logger.info('Starting scheduled danger classification scan');

  try {
    const repos = getRepositories();

    // The instance's settings, read through the one door
    // (`chatSettings.findForInstance`): one row, or none before the first save.
    // The table can also hold stale rows for retired user ids; none of those is
    // a user to sweep.
    const settings = await repos.chatSettings.findForInstance();

    let usersProcessed = 0;
    let chatsEnqueued = 0;
    let totalChats = 0;

    if (!settings) {
      logger.debug('No chat settings saved yet; nothing to sweep');
    } else if (!wantsSummaryClassification(settings)) {
      logger.debug('Skipping user without summary classification', { userId: settings.userId });
    } else {
      const swept = await sweepUnclassifiedChats(settings.userId);
      totalChats = swept.totalChats;
      chatsEnqueued = swept.chatsEnqueued;
      usersProcessed = 1;
    }

    logger.info('Scheduled danger scan completed', {
      usersProcessed,
      chatsEnqueued,
      totalChats,
    });

    return { usersProcessed, chatsEnqueued };
  } catch (error) {
    logger.error('Scheduled danger scan failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Enqueue classification (or the summary that chains into it) for each of the
 * user's chats that needs one.
 */
async function sweepUnclassifiedChats(userId: string): Promise<{ totalChats: number; chatsEnqueued: number }> {
  const repos = getRepositories();

  // Get all chats for this user
  const chats = await repos.chats.findByUserId(userId);
  const totalChats = chats.length;
  let chatsEnqueued = 0;

  // Filter to chats needing classification:
  // 1. Never classified (isDangerousChat is null/undefined)
  // 2. Classified as safe but message count has changed since classification
  //    (dangerous chats are sticky and never re-checked)
  // Moderation-exempt chat types (Help Chat, Brahma Console) are never
  // enqueued — the Concierge does not operate there at all.
  // Operator-decided chats (Vouched Safe or Uncensored) are always
  // skipped — nothing may reclassify a chat out from under the operator.
  const unclassified = chats.filter((chat) => {
    if (isModerationExemptChatType(chat.chatType)) return false;
    if (!isClassifierOnDuty(chat)) return false;
    if (chat.isDangerousChat == null) return true;
    if (chat.isDangerousChat === false &&
        chat.dangerClassifiedAtMessageCount != null &&
        (chat.messageCount ?? 0) > chat.dangerClassifiedAtMessageCount) {
      return true;
    }
    return false;
  });

  if (unclassified.length === 0) {
    return { totalChats, chatsEnqueued };
  }

  // Get available connection profiles for this user
  const availableProfiles = await repos.connections.findByUserId(userId);

  // Build a set of valid profile IDs for quick lookup
  const validProfileIds = new Set(availableProfiles.map((p) => p.id));

  for (const chat of unclassified) {
    // Find a connection profile ID:
    // 1. First LLM-controlled participant with a connectionProfileId that still exists
    // 2. Fall back to first available profile from user's profiles
    let connectionProfileId: string | null = null;

    if (chat.participants && chat.participants.length > 0) {
      const llmParticipant = chat.participants.find(
        (p) => p.controlledBy !== 'user' && p.connectionProfileId && validProfileIds.has(p.connectionProfileId)
      );
      if (llmParticipant?.connectionProfileId) {
        connectionProfileId = llmParticipant.connectionProfileId;
      }
    }

    if (!connectionProfileId && availableProfiles.length > 0) {
      connectionProfileId = availableProfiles[0].id;
    }

    if (!connectionProfileId) {
      continue;
    }

    try {
      if (chat.contextSummary || chat.scenarioText) {
        // Has a summary, or a scenario to stand in for one until the first
        // fold → classify directly. The handler picks between them and
        // reports which it used. Before bug 158 the scenario arrived here
        // disguised as a summary, so this branch already took every
        // scenario-bearing chat; naming it changes nothing but the log.
        await enqueueChatDangerClassification(
          userId,
          { chatId: chat.id, connectionProfileId },
          { lane: 'backfill' }
        );
        chatsEnqueued++;
      } else if ((chat.messageCount ?? 0) > 50) {
        // No summary and no scenario, long chat → summarize first (chaining handles classification)
        await enqueueContextSummary(
          userId,
          { chatId: chat.id, connectionProfileId, forceRegenerate: false },
          { lane: 'backfill' }
        );
        chatsEnqueued++;
      } else {
        // No summary and no scenario, short chat → classify from raw messages
        await enqueueChatDangerClassification(
          userId,
          { chatId: chat.id, connectionProfileId },
          { lane: 'backfill' }
        );
        chatsEnqueued++;
      }
    } catch (enqueueError) {
      logger.warn('Failed to enqueue job for chat', {
        chatId: chat.id,
        userId: userId,
        error: enqueueError instanceof Error ? enqueueError.message : String(enqueueError),
      });
    }
  }

  return { totalChats, chatsEnqueued };
}
