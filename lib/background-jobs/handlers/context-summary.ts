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
import { generateContextSummary } from '@/lib/chat/context-summary';
import { throwIfLostToTimeout } from '@/lib/memory/cheap-llm-tasks';
import { enqueueChatDangerClassification } from '../queue-service';
import { laneOfJob } from '../job-lanes';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import type { ContextSummaryPayload } from '../queue-service';
import { getInstanceSettings } from '@/lib/instance-settings';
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

  const chatSettings = await getInstanceSettings();

  const availableProfiles = await repos.connections.findAll();

  const result = await generateContextSummary({
    userId: SINGLE_USER_ID,
    chatId: payload.chatId,
    connectionProfile,
    cheapLLMSettings: chatSettings.cheapLLMSettings,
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
