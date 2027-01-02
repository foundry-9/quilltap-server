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
 * A chat that was judged dangerous and is still Moderated has a verdict nobody
 * acted on, because its move failed or the server stopped first. The scan makes
 * the move from the stored verdict ({@link applyWaitingVerdicts}) and asks no
 * classifier. A move that fails again is tried at the next scan.
 *
 * A chat whose check keeps failing is asked about less and less often
 * ({@link chatsToAskAbout}): a failed check stores nothing on the chat, so the
 * scan would otherwise queue it again every time, for ever. Only the scan holds
 * back. A turn, a new summary and `reclassify-danger` queue their own job.
 *
 * Decision tree per unclassified chat:
 * - Has contextSummary or scenarioText → enqueue CHAT_DANGER_CLASSIFICATION directly
 * - Neither, messageCount > 50 → enqueue CONTEXT_SUMMARY (chains the classification, summary made or not)
 * - Neither, messageCount <= 50 → enqueue CHAT_DANGER_CLASSIFICATION (handler uses raw messages)
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { isModerationExemptChatType } from '@/lib/schemas/chat.types';
import type { ChatMetadataBase } from '@/lib/schemas/types';
import { readConciergeSettings } from '@/lib/concierge/resolver';
import { awaitsClassifierSwitch, isClassifierOnDuty } from '@/lib/concierge/chat-override';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { maybeSwitchAfterClassification, storedVerdict } from '@/lib/services/dangerous-content/classifier-switch';
import { anchorProfileFor } from '@/lib/llm/chat-background-model';
import { enqueueChatDangerClassification, enqueueContextSummary } from './queue-service';
import { createIntervalScheduler } from './interval-scheduler';
import type { DangerClassificationRecord } from '@/lib/database/repositories/background-jobs.repository';
import { getInstanceSettings, type InstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('ScheduledDangerScan');

/** Default interval: run every 10 minutes */
const DEFAULT_SCAN_INTERVAL_MS = 10 * 60 * 1000;

/** How long a chat is left alone after its first failed classification; it doubles with each one after. */
const FIRST_WAIT_MS = 10 * 60 * 1000;
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

/** When this many chats in a row could not be classified, the fault is the classifier's and not the chats'. */
const CHATS_THAT_SAY_IT_IS_DOWN = 10;

/**
 * Whether the instance has asked for the summary classifier and its sweep:
 * the Concierge on duty, and the summary classifier opted in. Per-chat state
 * (Moderated only) is checked chat by chat below.
 */
function wantsSummaryClassification(settings: Pick<InstanceSettings, 'conciergeSettings'>): boolean {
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
    // The instance's settings, read through the one reader
    // (`getInstanceSettings`), with the defaults before the first save. The
    // sweep is for the single user: a stale row for a retired user id is not
    // a user to sweep.
    const settings = await getInstanceSettings({ require: ['conciergeSettings'] });

    let usersProcessed = 0;
    let chatsEnqueued = 0;
    let totalChats = 0;

    if (!wantsSummaryClassification(settings)) {
      logger.debug('Skipping user without summary classification', { userId: SINGLE_USER_ID });
    } else {
      const swept = await sweepUnclassifiedChats();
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
      error: getErrorMessage(error),
    });
    throw error;
  }
}

/** When the scan may ask about a chat again, after `failures` jobs in a row that used all their attempts. */
function askAgainAt({ failures, lastFailedAt }: DangerClassificationRecord): number {
  if (failures === 0 || !lastFailedAt) return 0;
  return Date.parse(lastFailedAt) + Math.min(FIRST_WAIT_MS * 2 ** (failures - 1), LONGEST_WAIT_MS);
}

/**
 * Whether the classifier fails for everyone: of the chats that last got a
 * verdict or used up a job, the most recent all did the latter. A job that ended
 * without either, such as an empty chat's, says nothing.
 */
function classifierIsDown(records: readonly DangerClassificationRecord[]): boolean {
  const heardAt = (r: DangerClassificationRecord) => r.lastFailedAt ?? r.lastVerdictAt ?? '';
  const latest = records
    .filter(r => heardAt(r) !== '')
    .sort((a, b) => (heardAt(a) < heardAt(b) ? 1 : -1))
    .slice(0, CHATS_THAT_SAY_IT_IS_DOWN);
  return latest.length === CHATS_THAT_SAY_IT_IS_DOWN && latest.every(r => r.failures > 0);
}

/** Without a summary or a scenario, a long chat is summarized first, and its classification follows from that. */
function needsSummaryFirst(chat: Pick<ChatMetadataBase, 'contextSummary' | 'scenarioText' | 'messageCount'>): boolean {
  return !chat.contextSummary && !chat.scenarioText && (chat.messageCount ?? 0) > 50;
}

/**
 * Which of the chats that need a classification the scan queues now.
 *
 * - One whose classification is queued already is left to that job. A new one
 *   would replace a job that waits for its next attempt and start its attempts
 *   afresh, so that it never counted as failed.
 * - One whose classifications keep failing waits longer after each.
 * - While the classifier fails for everyone, one of the chats with failures is
 *   queued to try it, the one whose last job ended first, so that they take
 *   turns. A chat without failures is never held back, and neither is one that is
 *   summarized first: its summary may fail, and then nothing records its turn.
 */
async function chatsToAskAbout(chats: ChatMetadataBase[]): Promise<ChatMetadataBase[]> {
  const records = await getRepositories().backgroundJobs.findDangerClassificationRecords();
  const recordOf = new Map(records.map(r => [r.chatId, r]));
  const now = Date.now();
  let queued = 0;
  let waiting = 0;
  const due = chats.filter(({ id }) => {
    const record = recordOf.get(id);
    if (!record) return true;
    if (record.queued) queued++;
    else if (askAgainAt(record) > now) waiting++;
    else return true;
    return false;
  });

  const down = classifierIsDown(records);
  let asked = due;
  if (down) {
    const lastEnd = (chat: ChatMetadataBase) => recordOf.get(chat.id)?.lastEndedAt ?? '';
    const taking = due.filter(chat => (recordOf.get(chat.id)?.failures ?? 0) > 0 && !needsSummaryFirst(chat));
    const next = taking.reduce<ChatMetadataBase | null>((first, chat) => (first && lastEnd(first) <= lastEnd(chat) ? first : chat), null);
    const held = new Set(taking.filter(chat => chat !== next));
    asked = due.filter(chat => !held.has(chat));
  }
  logger.debug('Chose the chats to classify', {
    needClassification: chats.length,
    asked: asked.length,
    skippedQueuedAlready: queued,
    skippedWaitingAfterFailures: waiting,
    skippedClassifierDown: due.length - asked.length,
    classifierDown: down,
  });
  return asked;
}

/**
 * Move the chats whose dangerous verdict was stored and not acted on. Each move
 * takes a turn on the connection: the commit hook's own are kept out of another
 * job's open transaction by the apply chain, which a scan is not in.
 */
async function applyWaitingVerdicts(chats: readonly ChatMetadataBase[]): Promise<void> {
  const waiting = chats.filter(chat => !isModerationExemptChatType(chat.chatType) && awaitsClassifierSwitch(chat));
  if (waiting.length === 0) return;
  let moved = 0;
  for (const chat of waiting) {
    const { switched } = await withConnectionTurn('main', 'apply a stored danger verdict', () =>
      maybeSwitchAfterClassification(chat.id, storedVerdict(chat)));
    if (switched) moved++;
  }
  logger.info('Applied the danger verdicts that had not moved their chats', { waiting: waiting.length, moved });
}

/**
 * Enqueue classification (or the summary that chains into it) for each of the
 * user's chats that needs one.
 */
async function sweepUnclassifiedChats(): Promise<{ totalChats: number; chatsEnqueued: number }> {
  const repos = getRepositories();

  // Get all chats for this user
  const chats = await repos.chats.findAll();
  const totalChats = chats.length;
  let chatsEnqueued = 0;

  await applyWaitingVerdicts(chats);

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
  const asked = await chatsToAskAbout(unclassified);
  if (asked.length === 0) {
    return { totalChats, chatsEnqueued };
  }

  // Read once for all the chats. Profiles that cannot be read end this scan, and
  // are not taken for an instance that has none.
  const profiles = await repos.connections.findAllOrThrow();

  for (const chat of asked) {
    const connectionProfileId = anchorProfileFor(chat, profiles)?.id;
    if (!connectionProfileId) {
      logger.debug('No connection profile to classify chats with', { chats: asked.length });
      break;
    }

    try {
      if (needsSummaryFirst(chat)) {
        // The summary job chains the classification whether or not it made a
        // summary, so a chat with too few turns to fold is classified from its
        // messages. When the job itself fails, nothing is chained, and the next
        // scan queues it again.
        await enqueueContextSummary(
          { chatId: chat.id, connectionProfileId, forceRegenerate: false },
          { lane: 'backfill' }
        );
        chatsEnqueued++;
      } else {
        // The handler reads the summary, else the scenario, else the messages of
        // a short chat, and reports which it used.
        await enqueueChatDangerClassification(
          { chatId: chat.id, connectionProfileId },
          { lane: 'backfill' }
        );
        chatsEnqueued++;
      }
    } catch (enqueueError) {
      logger.warn('Failed to enqueue job for chat', {
        chatId: chat.id,
        error: getErrorMessage(enqueueError),
      });
    }
  }

  return { totalChats, chatsEnqueued };
}
