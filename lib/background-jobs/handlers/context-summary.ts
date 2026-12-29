/**
 * Context Summary Job Handler
 *
 * Handles CONTEXT_SUMMARY background jobs by updating the running
 * context summary for a chat conversation.
 *
 * Delegates to the in-process `generateContextSummary` so that the
 * background path and the live message-loop path share one source of
 * truth — turn-based folds anchored on `lastSummaryTurn`, never the
 * title-check cursor (`lastRenameCheckInterchange`).
 *
 * The danger classification is chained whether or not a summary was made: the
 * classifier reads the scenario or the raw messages of a chat without one. Were
 * it chained only after a summary, a chat with too few turns to fold would
 * never be classified, and the danger scan would queue it on every run (#924).
 */

import type { BackgroundJob, ChatMetadata } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import {
  generateContextSummary,
  isContextSummaryFoldInFlight,
  type GenerateSummaryOptions,
  type SummaryGenerationResult,
} from '@/lib/chat/context-summary';
import { throwIfLostToTimeout } from '@/lib/memory/cheap-llm-tasks';
import { enqueueChatDangerClassification } from '../queue-service';
import { laneOfJob } from '../job-lanes';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import type { ContextSummaryPayload } from '../queue-service';
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * Enqueue the chat's danger classification — only when its Concierge policy
 * has the summary classifier on (on duty, Moderated, and opted in). Never
 * throws: the summary job's own work is done.
 */
async function chainDangerClassification(
  job: BackgroundJob,
  payload: ContextSummaryPayload,
  chat: ChatMetadata,
  chatSettings: Awaited<ReturnType<typeof getInstanceSettings>>,
): Promise<void> {
  try {
    const conciergePolicy = resolveConciergeSettings(chatSettings, chat);
    if (!conciergePolicy.summaryClassification) {
      logger.debug('[ContextSummary] Summary classification off for this chat; not chaining', {
        jobId: job.id,
        chatId: payload.chatId,
        conciergeSource: conciergePolicy.source,
      });
      return;
    }
    await enqueueChatDangerClassification(
      {
        chatId: payload.chatId,
        connectionProfileId: payload.connectionProfileId,
      },
      // Same request, same lane: a scan's summary classifies in backfill.
      { lane: laneOfJob(job) }
    );
  } catch (chainError) {
    logger.warn('[ContextSummary] Failed to chain danger classification job', {
      jobId: job.id,
      chatId: payload.chatId,
      error: getErrorMessage(chainError),
    });
  }
}

/** How often one job folds again after the chat changed under its fold. */
const MAX_FOLDS_PER_JOB = 3;

/**
 * Fold, and fold again when the result did not last: the chat changed during
 * the fold and it was dropped, or the summary was withdrawn after it was stored
 * (#1102). The fold may be another job's that this one joined, begun before
 * "Rebuild Summary" cleared the summary and queued this job; without a second
 * fold the rebuild would end with no summary. So a joined fold that failed, for
 * whatever reason, is followed by one of this job's own; a failure of its own
 * is the answer. Each fold reads the chat afresh.
 *
 * @throws when no fold of its own could be made or kept, so that the queue
 * tries again later
 */
async function foldUntilKept(
  jobId: string,
  options: GenerateSummaryOptions,
): Promise<SummaryGenerationResult> {
  let joinedFailure = false;
  for (let attempt = 1; attempt <= MAX_FOLDS_PER_JOB; attempt++) {
    // Asked just before the call, with no await between: whether it will join.
    const joined = isContextSummaryFoldInFlight(options.chatId);
    const result = await generateContextSummary(options);
    let lost = result.superseded === true;
    if (result.success && result.wasGenerated) {
      const chat = await getRepositories().chats.findById(options.chatId);
      lost = chat !== null && chat.contextSummary == null;
    }
    joinedFailure = !lost && joined && !result.success;
    if (joinedFailure) {
      logger.info('[ContextSummary] The fold this job joined failed; folding again', {
        jobId,
        chatId: options.chatId,
        attempt,
        maxAttempts: MAX_FOLDS_PER_JOB,
        error: result.error,
        timedOut: result.timedOut === true,
      });
      continue;
    }
    if (!lost) return result;
    logger.info('[ContextSummary] The chat changed under the fold; its summary was not kept', {
      jobId,
      chatId: options.chatId,
      attempt,
      maxAttempts: MAX_FOLDS_PER_JOB,
    });
  }
  throw new Error(joinedFailure
    ? 'The summary updates this job joined kept failing'
    : 'The chat kept changing while its summary was being written');
}

/**
 * Handle a context summary update job
 */
export async function handleContextSummary(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as ContextSummaryPayload;
  const repos = getRepositories();

  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    throw new Error(`Chat not found: ${payload.chatId}`);
  }

  const connectionProfile = await repos.connections.findById(payload.connectionProfileId);
  if (!connectionProfile) {
    throw new Error(`Connection profile not found: ${payload.connectionProfileId}`);
  }

  const chatSettings = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES });

  const availableProfiles = await repos.connections.findAll();

  const result = await foldUntilKept(job.id, {
    userId: SINGLE_USER_ID,
    chatId: payload.chatId,
    connectionProfile,
    availableProfiles,
    forceRegenerate: payload.forceRegenerate ?? false,
  });

  if (!result.success || !result.wasGenerated) {
    logger.warn('[ContextSummary] Summary update did not run', {
      jobId: job.id,
      chatId: payload.chatId,
      error: result.error,
      timedOut: result.timedOut === true,
    });
    // The summary was never produced — not produced and found wanting. Fail
    // the job so it is retried and, failing that, visible (bug 107).
    throwIfLostToTimeout(result, 'update-context-summary');
    logger.debug('[ContextSummary] No summary made; the classifier reads what the chat has', {
      jobId: job.id,
      chatId: payload.chatId,
    });
    await chainDangerClassification(job, payload, chat, chatSettings);
    return;
  }

  logger.info('[ContextSummary] Summary updated', {
    jobId: job.id,
    chatId: payload.chatId,
    summaryLength: result.summary?.length ?? 0,
  });

  await chainDangerClassification(job, payload, chat, chatSettings);
}
