/**
 * System Tools — the background-job queue view and its controls.
 *
 * Served by `server/routes/v1/system/tools/route.ts`:
 *   GET  ?action=tasks-queue      - queue status, active jobs, processor status
 *   POST ?action=tasks-queue-start / tasks-queue-stop - start / stop the processor
 *   GET  ?action=job-concurrency  - the global concurrency cap
 *   POST ?action=job-concurrency  - set the global concurrency cap (1-32)
 */

import { z } from 'zod';
import type { RequestContext } from '@/lib/api/middleware';
import { serverError, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import type { BackgroundJob } from '@/lib/schemas/types';
import { CLAIMABLE } from '@/lib/schemas/job-status-sets';
import { isHeld, isHeldForApiKey, isHeldForNextTurn } from '@/lib/schemas/job.types';
import { laneForPriority } from '@/lib/background-jobs/job-lanes';
import { startProcessor, stopProcessor, getProcessorStatus, wakeProcessor } from '@/lib/background-jobs/processor';
import { getMaxConcurrentJobs, setMaxConcurrentJobs } from '@/lib/instance-settings';
import { toError } from '@/lib/error-utils';
import { publicJob } from '@/lib/background-jobs/public-job';

// ============================================================================
// Schemas
// ============================================================================

/** POST ?action=job-concurrency body. */
export const jobConcurrencyBodySchema = z.object({
  concurrency: z.number().int().min(1).max(32),
});

// ============================================================================
// Helpers
// ============================================================================

/** Jobs listed per status: the first this many the claimer would take. */
const TASKS_QUEUE_STATUS_WINDOW = 100;

function estimateTokensForJob(job: BackgroundJob): number {
  const baseTokens = 500;

  switch (job.type) {
    case 'MEMORY_EXTRACTION': {
      const payload = job.payload as { userMessage?: string; assistantMessage?: string };
      const userMsgTokens = Math.ceil((payload.userMessage?.length || 0) / 4);
      const assistantMsgTokens = Math.ceil((payload.assistantMessage?.length || 0) / 4);
      return baseTokens + userMsgTokens + assistantMsgTokens + 300;
    }
    case 'CONTEXT_SUMMARY': {
      return baseTokens + 2000;
    }
    case 'TITLE_UPDATE': {
      return baseTokens + 300;
    }
    case 'CHAT_DANGER_CLASSIFICATION': {
      return baseTokens + 1000;
    }
    case 'SCENE_STATE_TRACKING': {
      return baseTokens + 800;
    }
    case 'HISTORY_SWEEP': {
      return baseTokens + 3000;
    }
    case 'LLM_LOG_CLEANUP':
    case 'EMBEDDING_GENERATE':
    case 'EMBEDDING_REFIT':
    case 'EMBEDDING_REINDEX_ALL':
    case 'CHARACTER_AVATAR_GENERATION':
    case 'DISGUISE_REVEAL_MEMORIES':
    case 'CONVERSATION_RENDER': {
      // These jobs do not consume LLM text-generation tokens
      return 0;
    }
    case 'STORY_BACKGROUND_GENERATION': {
      // Image generation job — no LLM text tokens
      return 0;
    }
    default:
      return baseTokens;
  }
}

function getJobTypeName(type: string): string {
  const typeNames: Record<string, string> = {
    MEMORY_EXTRACTION: 'Memory Extraction',
    CONTEXT_SUMMARY: 'Context Summary',
    TITLE_UPDATE: 'Title Update',
    LLM_LOG_CLEANUP: 'LLM Log Cleanup',
    EMBEDDING_GENERATE: 'Embedding Generation',
    EMBEDDING_REFIT: 'Vocabulary Refit',
    EMBEDDING_REINDEX_ALL: 'Re-embed All Memories',
    STORY_BACKGROUND_GENERATION: 'Story Background',
    CHAT_DANGER_CLASSIFICATION: 'Danger Classification',
    SCENE_STATE_TRACKING: 'Scene State Tracking',
    HISTORY_SWEEP: 'History Sweep',
    DISGUISE_REVEAL_MEMORIES: 'Unmasking Memories',
    CHARACTER_AVATAR_GENERATION: 'Avatar Generation',
    CONVERSATION_RENDER: 'Conversation Render',
  };
  return typeNames[type] || type;
}

/**
 * Sort jobs into the order they will run: PROCESSING first; then the jobs the
 * claimer can take now, as it takes them (lane, then oldest); then the jobs
 * not yet claimable (a retry in backoff, a paused job) by when they are
 * scheduled; last, the jobs HELD (for their chat's next turn or for an API
 * key), oldest first.
 */
export function sortInClaimOrder(jobs: BackgroundJob[], now: string): void {
  const group = (job: BackgroundJob): number => {
    if (job.status === 'PROCESSING') return 0;
    if (isHeld(job)) return 3;
    if (CLAIMABLE.includes(job.status) && job.scheduledAt <= now) return 1;
    return 2;
  };
  jobs.sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    if (ga === 1) {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAt.localeCompare(b.createdAt);
    }
    return a.scheduledAt.localeCompare(b.scheduledAt);
  });
}

// ============================================================================
// Handlers
// ============================================================================

export async function handleTasksQueue(_req: Request, context: RequestContext) {
  const { user, repos } = context;

  try {
    logger.debug('[System Tools v1] Fetching tasks queue status', { userId: user.id });

    const repo = repos.backgroundJobs;
    const stats = await repo.getStats();

    // Each status is read in claim order, so the window holds the jobs that
    // run next rather than the newest; the totals come from counts below.
    const window = { limit: TASKS_QUEUE_STATUS_WINDOW, order: 'claim' } as const;
    const pendingJobs = await repo.findWindow('PENDING', window);
    const processingJobs = await repo.findWindow('PROCESSING', window);
    const failedJobs = await repo.findWindow('FAILED', window);
    const pausedJobs = await repo.findWindow('PAUSED', window);
    const heldJobs = await repo.findWindow('HELD', window);
    const retryableFailed = await repo.countRetryableFailed();

    logger.debug('[System Tools v1] Read the queue windows', {
      pending: pendingJobs.length,
      processing: processingJobs.length,
      failed: failedJobs.length,
      paused: pausedJobs.length,
      held: heldJobs.length,
    });

    const jobMap = new Map<string, BackgroundJob>();
    for (const job of [
      ...processingJobs,
      ...pendingJobs,
      ...failedJobs.filter((j: BackgroundJob) => j.attempts < j.maxAttempts),
      ...pausedJobs,
      ...heldJobs,
    ]) {
      if (!jobMap.has(job.id)) {
        jobMap.set(job.id, job);
      }
    }
    const activeJobs = Array.from(jobMap.values());

    sortInClaimOrder(activeJobs, new Date().toISOString());

    // Build a character name cache for jobs that only have characterId
    const characterNameCache = new Map<string, string>();
    for (const job of activeJobs) {
      const payload = job.payload as Record<string, unknown>;
      if (payload.characterId && !payload.characterName) {
        const charId = payload.characterId as string;
        if (!characterNameCache.has(charId)) {
          try {
            const character = await repos.characters.findById(charId);
            if (character) {
              characterNameCache.set(charId, character.name);
            }
          } catch {
            // Character lookup failed, skip
          }
        }
      }
    }

    let totalEstimatedTokens = 0;
    const jobDetails = activeJobs.map((job) => {
      const estimatedTokens = estimateTokensForJob(job);
      totalEstimatedTokens += estimatedTokens;

      const payload = job.payload as Record<string, unknown>;

      // Resolve character name from payload or cache
      const characterName = (payload.characterName as string | undefined)
        || characterNameCache.get(payload.characterId as string)
        || undefined;

      return {
        id: job.id,
        type: job.type,
        typeName: getJobTypeName(job.type),
        status: job.status,
        priority: job.priority,
        lane: laneForPriority(job.priority),
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        scheduledAt: job.scheduledAt,
        startedAt: job.startedAt,
        lastError: publicJob(job).lastError,
        estimatedTokens,
        chatId: payload.chatId as string | undefined,
        characterName,
        // An avatar refresh held until the chat's next turn (status HELD).
        awaitingTurn: isHeldForNextTurn(job),
        // An embedding job held until its profile has an API key (#648).
        awaitingKey: isHeldForApiKey(job),
      };
    });

    const processorStatus = getProcessorStatus();
    const maxConcurrentJobs = await getMaxConcurrentJobs();
    return successResponse({
      stats: {
        pending: stats.pending,
        processing: stats.processing,
        failed: stats.failed,
        completed: stats.completed,
        dead: stats.dead,
        paused: stats.paused,
        held: stats.held,
        // From the counts, not the job list: each status list is a window of
        // TASKS_QUEUE_STATUS_WINDOW rows, so a backlog (the first-run
        // embedding reindex) would otherwise read short. Held jobs are listed,
        // so they are counted here too (the toolbar chips leave them out).
        activeTotal: stats.pending + stats.processing + stats.paused + stats.held + retryableFailed,
      },
      jobs: jobDetails,
      totalEstimatedTokens,
      processorStatus,
      maxConcurrentJobs,
    });
  } catch (error) {
    logger.error(
      '[System Tools v1] Error fetching tasks queue status',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to fetch queue status');
  }
}

/**
 * Start or stop the processor: `POST ?action=tasks-queue-start` /
 * `?action=tasks-queue-stop`; `mode` comes from the action.
 */
export function handleTasksQueueControl(mode: 'start' | 'stop') {
  return async (req: Request, context: RequestContext) => {
  const { user } = context;

  try {
    const action = mode;

    logger.info('[System Tools v1] Tasks queue control action', {
      userId: user.id,
      action,
    });

    if (action === 'start') {
      startProcessor();
    } else {
      // Resolves once the child has drained its in-flight jobs (or been
      // killed after the drain window) and the rest have been handed back.
      await stopProcessor();
    }

    const processorStatus = getProcessorStatus();
    return successResponse({
      success: true,
      action,
      processorStatus,
    });
  } catch (error) {
    if (error instanceof z.ZodError) throw error;
    logger.error(
      '[System Tools v1] Error controlling tasks queue',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to control queue');
  }
  };
}

export async function handleJobConcurrency(_req: Request, context: RequestContext) {
  const { user } = context;
  try {
    logger.debug('[System Tools v1] Reading job concurrency cap', { userId: user.id });
    const concurrency = await getMaxConcurrentJobs();
    return successResponse({ success: true, concurrency });
  } catch (error) {
    logger.error(
      '[System Tools v1] Error reading job concurrency cap',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to read job concurrency');
  }
}

export async function handleJobConcurrencyControl(req: Request, context: RequestContext) {
  const { user } = context;
  // A missing or malformed body is an absent cap, which the schema refuses.
  const body: unknown = await req.json().catch(() => ({}));
  const { concurrency } = jobConcurrencyBodySchema.parse(body);

  try {
    await setMaxConcurrentJobs(concurrency);
    // Nudge the dispatcher so the new cap applies immediately rather than on the
    // next 2 s poll.
    wakeProcessor();

    logger.info('[System Tools v1] Background-job concurrency cap updated', {
      userId: user.id,
      concurrency,
    });
    return successResponse({ success: true, concurrency });
  } catch (error) {
    logger.error(
      '[System Tools v1] Error setting job concurrency cap',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to set job concurrency');
  }
}
