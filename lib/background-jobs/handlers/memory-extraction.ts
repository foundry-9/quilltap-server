/**
 * Memory Extraction Job Handler
 *
 * One MEMORY_EXTRACTION job is one unit of work for the extraction pipeline
 * (`lib/memory/extraction/`): it builds the extraction context once and runs
 * the passes its `pass` names.
 *
 *  - `'turn'` (the default) — the turn the payload's opener (and, in
 *    autonomous rooms, anchor) locate, through `self-turn` and `other-turn`.
 *    A live turn's jobs run one at a time: one that finds another ahead of it
 *    queues itself again for later and ends (#956). A `reread` (an edited
 *    line, a swipe re-roll) waits the same way, and retires what the job ahead
 *    wrote before it reads the turn whole (#1009). A job whose opener was
 *    deleted hands the lines that stayed to a job of the turn they joined
 *    (#1130).
 *  - `'other-fold'` / `'episode-fold'` — a fold pass's catch-up over the
 *    chat's backlog past that pass's cursor. A job that leaves slices unread
 *    (the slice cap, or a slice that lost work after others were read)
 *    enqueues its successor, keyed on the cursor it advanced to.
 *  - `'episode-fold'` with `episodeRange` — the automatic episodes written
 *    again for one removed scene close's stretch, the chat's cursor untouched
 *    (#677). A job that leaves part of the range unread enqueues its
 *    successor from where it stopped.
 *
 * A pass lost to a cheap-LLM timeout is work that never happened, and nothing
 * else re-queues it, so the job fails for a retry rather than reporting a
 * clean finish over the hole (bug 107). So is a turn with an answer that was cut
 * off, had another shape or was empty; a fold reads such a slice again itself,
 * in halves (`fold.ts`). So is a window whose memories met an
 * embedding outage. Admission commits in the parent at
 * once while the job's own writes are dropped when it fails (the `turn` cursor
 * among them; a fold pass's cursor commits with its memories, #1119), so a job
 * fails only when it admitted nothing (#1113): a window that lost anything is
 * not admitted, and a fold job that read a slice before the lost one completes
 * and leaves the rest to its successor. The exception is a turn job's last
 * attempt, which keeps what was answered because no retry follows. After a
 * timeout it still fails. One whose answers were only not whole, or that kept
 * what the embedder managed, completes, so that its cursor lands: a model that
 * never answers in the asked form would otherwise have every later job of an
 * autonomous room read the whole room again.
 */

import { runRemovedStretchEpisodes, runSceneClosePass } from '@/lib/scene-close/pass';
import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import {
  buildExtractionContext,
  ExtractionContextError,
  lostWork,
  runFoldCatchup,
  runTurnExtraction,
  withoutLoss,
  type ExtractionContext,
  type PassResult,
} from '@/lib/memory/extraction';
import { CheapLLMTaskLostError } from '@/lib/memory/cheap-llm-tasks';
import { EmbeddingError } from '@/lib/embedding/embedding-service';
import { createMemoryExtractionEvent } from '@/lib/services/system-events.service';
import { estimateMessageCost } from '@/lib/services/cost-estimation.service';
import { logger } from '@/lib/logger';
import { withRecallLines } from '@/lib/memory/recall/deliver';
import { rereadStart, retireTurnMemoriesBeforeReread } from '@/lib/services/chat-message/message-edit-impact';
import {
  enqueueMemoryExtraction,
  joinedTurnOf,
  memoryExtractionPassOf,
  recordTurnPutOff,
  recordTurnReadThrough,
  turnExtractionWaitUntil,
  turnReadThrough,
  type MemoryExtractionPayload,
} from '../queue-service';
import { laneOfJob } from '../job-lanes';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { summaryReaders } from '@/lib/chat/context/seat-reach';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * What every extraction job does after its passes: fail for a retry when a
 * pass was lost to a timeout, or when nothing was admitted because an answer
 * was not whole or the embedder was out; keep the debug lines on the message
 * they describe; and book the cheap-LLM tokens.
 */
export async function finishExtractionJob(
  job: BackgroundJob,
  ctx: ExtractionContext,
  result: PassResult,
  opts: { taskLabel: string; debugMessageId?: string | null },
): Promise<void> {
  const chatId = ctx.chat.id;
  if (result.timedOut > 0) {
    logger.error('[MemoryExtraction] Extraction passes lost to a cheap-LLM timeout; failing the job for retry', {
      jobId: job.id,
      chatId,
      task: opts.taskLabel,
      passesLostToTimeout: result.timedOut,
    });
    throw new CheapLLMTaskLostError(opts.taskLabel, `${result.timedOut} pass(es) timed out`);
  }
  if (result.notWhole > 0 && result.withheld) {
    logger.error('[MemoryExtraction] Extraction answers were cut off, empty or not in the asked form; failing the job for retry', {
      jobId: job.id,
      chatId,
      task: opts.taskLabel,
      answersNotWhole: result.notWhole,
    });
    throw new CheapLLMTaskLostError(
      opts.taskLabel,
      `${result.notWhole} answer(s)`,
      'got an answer that was cut off, empty or not in the form it asked for',
    );
  }
  if (result.withheld) {
    logger.error('[MemoryExtraction] New memories could not be embedded; failing the job for retry', {
      jobId: job.id,
      chatId,
      task: opts.taskLabel,
      error: result.embeddingError,
    });
    throw new EmbeddingError(
      `New memories (${opts.taskLabel}) could not be embedded, so none were saved: ${result.embeddingError ?? 'no reason given'}`,
    );
  }
  if (result.notWhole > 0) {
    logger.warn('[MemoryExtraction] No whole answer on the last attempt either; kept what the answers finished and took the text as read', {
      jobId: job.id,
      chatId,
      task: opts.taskLabel,
      answersNotWhole: result.notWhole,
      candidates: result.admitted.length,
    });
  }
  if (result.embeddingsLost > 0) {
    logger.warn('[MemoryExtraction] Some memories could not be embedded on the last attempt; the rest were kept', {
      jobId: job.id,
      chatId,
      task: opts.taskLabel,
      embeddingsLost: result.embeddingsLost,
      error: result.embeddingError,
    });
  }

  if (opts.debugMessageId && result.debugLogs.length > 0) {
    try {
      // The turn's recall record (written by the finalizer) stays; this job's
      // lines replace any earlier extraction's. A line the transcript leaves
      // out (deleted, or its row is damaged) gets none: the write is buffered,
      // and one the parent cannot make fails the job with its memories.
      const message = (await ctx.messages()).find(m => m.id === opts.debugMessageId);
      if (message) {
        await getRepositories().chats.updateMessage(chatId, opts.debugMessageId, {
          debugMemoryLogs: withRecallLines(message.debugMemoryLogs, result.debugLogs),
        });
      } else {
        logger.debug('[MemoryExtraction] The transcript does not hold the line the debug logs go on; left out', {
          jobId: job.id, chatId, messageId: opts.debugMessageId,
        });
      }
    } catch (e) {
      logger.warn('[MemoryExtraction] Failed to store debug logs', {
        jobId: job.id,
        error: getErrorMessage(e),
      });
    }
  }

  if (result.usage.promptTokens || result.usage.completionTokens) {
    const profile = ctx.route.connectionProfile;
    try {
      const costResult = await estimateMessageCost(
        profile.provider,
        profile.modelName,
        result.usage.promptTokens,
        result.usage.completionTokens,
      );
      await createMemoryExtractionEvent(chatId, result.usage, profile.provider, profile.modelName, costResult.cost);
    } catch (e) {
      logger.warn('[MemoryExtraction] Failed to emit token tracking event', {
        jobId: job.id,
        error: getErrorMessage(e),
      });
    }
  }
}

/**
 * The context for an extraction job, or null when the chat is gone (nothing
 * to do). A missing connection profile is a job failure.
 */
export async function extractionContextForJob(
  job: BackgroundJob,
  chatId: string,
  connectionProfileId: string,
  extra: { extraCharacterIds?: string[]; backfill?: boolean } = {},
): Promise<ExtractionContext | null> {
  const connectionProfile = await getRepositories().connections.findById(connectionProfileId);
  if (!connectionProfile) throw new Error(`Connection profile not found: ${connectionProfileId}`);
  try {
    return await buildExtractionContext(chatId, SINGLE_USER_ID, { connectionProfile, summaryReaders, ...extra });
  } catch (error) {
    if (error instanceof ExtractionContextError && error.reason === 'no-chat') {
      logger.warn('[MemoryExtraction] Chat not found at job execution; skipping', { jobId: job.id, chatId });
      return null;
    }
    throw error;
  }
}

export async function handleMemoryExtraction(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as MemoryExtractionPayload;
  const pass = memoryExtractionPassOf(payload);
  if (pass === 'scene-close') {
    // A close's confirmed items, admitted for their witnesses: no model call,
    // so no extraction context to build.
    if (!payload.sceneCloseId) {
      logger.warn('[MemoryExtraction] scene-close pass without a close id; skipping', { jobId: job.id, chatId: payload.chatId });
      return;
    }
    const result = await runSceneClosePass(payload.sceneCloseId, job);
    logger.info('[MemoryExtraction] Scene-close pass processed', { jobId: job.id, chatId: payload.chatId, ...result });
    return;
  }
  // The job ahead commits the `turn` cursor as it completes; reading before
  // that would extract its lines a second time.
  const waitUntil = pass === 'turn' ? await turnExtractionWaitUntil(job) : null;
  if (waitUntil) {
    const followUpJobId = await enqueueMemoryExtraction(payload, {
      scheduledAt: waitUntil,
      lane: laneOfJob(job),
      // A waiting job of the turn was asked for later than this one.
      keepWaitingPayload: true,
      // A reread's follow-up is always a job of its own; see requeueRereadAfterRetiring.
      // An anchored turn's would be absorbed by this very job, which is running.
      ...(payload.reread || payload.extractionAnchorMessageId ? { skipDedupCheck: true } : {}),
    });
    await recordTurnPutOff(job);
    logger.debug('[MemoryExtraction] Another job of this turn is ahead; deferred to a follow-up', {
      jobId: job.id,
      chatId: payload.chatId,
      turnOpenerMessageId: payload.turnOpenerMessageId,
      followUpJobId,
      scheduledAt: waitUntil.toISOString(),
    });
    return;
  }
  if (pass === 'turn' && payload.reread && await requeueRereadAfterRetiring(job, payload)) return;
  const extractAfterMessageId = pass === 'turn' ? await rereadStart(payload) : null;
  if (extractAfterMessageId === undefined) {
    logger.debug('[MemoryExtraction] None of the reread\'s lines is left; nothing to read', { jobId: job.id, chatId: payload.chatId });
    return;
  }
  const ctx = await extractionContextForJob(job, payload.chatId, payload.connectionProfileId, {
    backfill: payload.backfill === true,
  });
  if (!ctx) return;

  if (pass === 'episode-fold' && payload.episodeRange) {
    await handleRemovedStretchEpisodes(job, payload, ctx);
    return;
  }

  if (pass !== 'turn') {
    const ignoreIdle = payload.ignoreIdle === true || payload.foldOtherIgnoreIdle === true;
    const result = await runFoldCatchup(ctx, pass, { ignoreIdle });
    logger.info('[MemoryExtraction] Fold catch-up processed', {
      jobId: job.id,
      chatId: payload.chatId,
      pass,
      skippedReason: result.skippedReason ?? null,
      slices: result.slices,
      created: result.createdIds.length,
      reinforced: result.reinforcedIds.length,
      cursorAdvancedTo: result.cursorAdvancedTo,
      slicesDeferred: result.slicesDeferred,
      timedOut: result.timedOut,
      notWhole: result.notWhole,
      embeddingsLost: result.embeddingsLost,
    });
    // The slices read stand, memories and cursor alike (#1119), so once a
    // slice was read the job has done its work: one that lost anything is the
    // successor's, not a reason to fail (#1113).
    const readThrough = result.cursorAdvancedTo;
    await finishExtractionJob(job, ctx, readThrough ? withoutLoss(result) : result, { taskLabel: `${pass}-catchup` });
    // The rest of a long backlog is the next job's, keyed on the cursor this
    // one advanced to so successive steps never dedupe into each other.
    // A slice deferred by the rate limit waits for the next fold or sweep, not
    // a successor that would meet the same cap at once.
    if ((result.slicesDeferred > 0 || lostWork(result)) && readThrough && result.skippedReason !== 'rate-limited') {
      await enqueueMemoryExtraction({
        chatId: payload.chatId,
        turnOpenerMessageId: null,
        extractionAnchorMessageId: null,
        connectionProfileId: payload.connectionProfileId,
        pass,
        cursor: readThrough,
        ...(ignoreIdle ? { ignoreIdle: true } : {}),
        ...(payload.backfill ? { backfill: true } : {}),
      }, { keepWaitingPayload: true });
      logger.debug('[MemoryExtraction] Fold catch-up continues in a follow-up job', {
        jobId: job.id,
        chatId: payload.chatId,
        pass,
        from: readThrough,
        slicesDeferred: result.slicesDeferred,
        timedOut: result.timedOut,
        notWhole: result.notWhole,
        embeddingsLost: result.embeddingsLost,
      });
    }
    return;
  }

  const result = await runTurnExtraction(ctx, {
    turnOpenerMessageId: payload.turnOpenerMessageId,
    extractionAnchorMessageId: payload.extractionAnchorMessageId ?? null,
    extractAfterMessageId,
    earlierReadThrough: from => turnReadThrough(job, from),
    ...(payload.reread ? { reread: true } : {}),
    ...(job.attempts >= job.maxAttempts ? { lastAttempt: true } : {}),
  });
  if (!result.hadContributions) {
    if (await handOnJoinedTurn(job, payload)) return;
    logger.info('[MemoryExtraction] Turn has no character contributions; skipping', {
      jobId: job.id,
      chatId: payload.chatId,
      turnOpenerMessageId: payload.turnOpenerMessageId,
    });
    return;
  }
  logger.info('[MemoryExtraction] Turn processed', {
    jobId: job.id,
    chatId: payload.chatId,
    turnOpenerMessageId: payload.turnOpenerMessageId,
    extractionAnchorMessageId: payload.extractionAnchorMessageId ?? null,
    candidates: result.admitted.length,
    created: result.createdIds.length,
    reinforced: result.reinforcedIds.length,
  });
  // The debug lines go on the turn's latest assistant message, where the
  // debug panel shows what the turn's extraction did.
  await finishExtractionJob(job, ctx, result, { taskLabel: 'memory-extraction', debugMessageId: result.sourceMessageId });
  await recordTurnReadThrough(job, result.readMessageIds);
}

/**
 * A turn job that read nothing because its opener was deleted: queue a job for
 * the turn its remaining lines have joined (#1130). True when it did.
 *
 * It is asked here, after the reading, so that a job which had read its turn
 * when the opener went never has it read twice. A live job's successor reads
 * past the `turn` cursor, or past what the joined turn's own jobs noted, so
 * only the lines that joined are new to it. A reread's successor is a reread of
 * the lines that joined, and what the joined turn had formed stays (S7.P1). A
 * backfill reads its turn whole, whatever was read before; its successor is a
 * reread of the whole joined turn, since that turn's own backfill may have read
 * the lines with it. Like every reread
 * queued from a running job, it is a row of its own
 * ({@link requeueRereadAfterRetiring}).
 */
async function handOnJoinedTurn(job: BackgroundJob, payload: MemoryExtractionPayload): Promise<boolean> {
  const joined = await joinedTurnOf(job);
  if (!joined) return false;
  const rereads = !!(payload.backfill || payload.reread);
  const followUpJobId = await enqueueMemoryExtraction({
    chatId: payload.chatId,
    turnOpenerMessageId: joined.turnOpenerMessageId,
    extractionAnchorMessageId: null,
    connectionProfileId: payload.connectionProfileId,
    ...(payload.backfill ? { backfill: true } : {}),
    ...(rereads
      ? {
          reread: {
            // One that read from given lines on goes on with those: the others'
            // memories stay, as when their opener was deleted with "Keep memories".
            messageIds: payload.reread?.fromLinesOn ? payload.reread.messageIds : joined.lineIds,
            reason: payload.reread?.reason ?? 'message-edit',
            ...(payload.reread ? { fromLinesOn: true } : {}),
          },
        }
      : {}),
  }, {
    lane: laneOfJob(job),
    maxAttempts: Math.max(1, job.maxAttempts - job.attempts + 1),
    keepWaitingPayload: true,
    ...(rereads ? { skipDedupCheck: true } : {}),
  });
  logger.info('[MemoryExtraction] Turn\'s opener was deleted; its lines go to a job of the turn they joined', {
    jobId: job.id,
    chatId: payload.chatId,
    turnOpenerMessageId: payload.turnOpenerMessageId,
    joinedTurnOpenerMessageId: joined.turnOpenerMessageId,
    lines: joined.lineIds.length,
    followUpJobId,
  });
  return true;
}

/**
 * Before a turn is read whole again for a rewritten line: retire what another
 * job of the turn wrote after the line's memories were retired. True when it
 * retired any; the reading is then a follow-up job's (#1009).
 *
 * It cannot be this job's. The deletions are buffered until it completes while
 * admission runs at once in the parent, so new memories would be folded into
 * rows about to be deleted. The follow-up keeps `reread`: should yet another
 * job of the turn run in between, it is waited for and cleared up after in the
 * same way. It is given the attempts this job has left, since a retry that
 * retires its own first attempt's memories must not start the count afresh.
 *
 * It is always a new row, never a waiting job's payload replaced. In the job
 * child that replacement is a buffered compare-and-set: a waiting job claimed
 * before the parent applies it keeps its old payload, and the reread would be
 * lost with the retirement committed. A live job left waiting is harmless, as
 * the two run one at a time ({@link turnExtractionWaitUntil}).
 */
async function requeueRereadAfterRetiring(job: BackgroundJob, payload: MemoryExtractionPayload): Promise<boolean> {
  const retired = await retireTurnMemoriesBeforeReread(payload);
  if (retired === 0) return false;
  const followUpJobId = await enqueueMemoryExtraction(payload, {
    lane: laneOfJob(job),
    maxAttempts: Math.max(1, job.maxAttempts - job.attempts + 1),
    skipDedupCheck: true,
  });
  logger.debug('[MemoryExtraction] Retired what an earlier job of the turn wrote; a follow-up reads it whole', {
    jobId: job.id,
    chatId: payload.chatId,
    turnOpenerMessageId: payload.turnOpenerMessageId,
    memoriesRetired: retired,
    followUpJobId,
  });
  return true;
}

/**
 * A ranged `episode-fold` job: a removed close's stretch given its automatic
 * episodes again (`runRemovedStretchEpisodes`). Part of the range left unread
 * (the slice cap, or a slice that lost work after earlier ones were read)
 * goes to a successor that starts where this one stopped, so the read slices
 * are never written twice; a job that read nothing and lost its first
 * slice fails for a retry as any extraction does.
 */
async function handleRemovedStretchEpisodes(
  job: BackgroundJob,
  payload: MemoryExtractionPayload,
  ctx: ExtractionContext,
): Promise<void> {
  const range = payload.episodeRange!;
  const result = await runRemovedStretchEpisodes(ctx, range);
  logger.info('[MemoryExtraction] Removed close\'s stretch re-episoded', {
    jobId: job.id,
    chatId: payload.chatId,
    sceneCloseId: range.sceneCloseId,
    skippedReason: result.skippedReason ?? null,
    slices: result.slices,
    created: result.createdIds.length,
    reinforced: result.reinforcedIds.length,
    readThrough: result.cursorAdvancedTo,
    slicesDeferred: result.slicesDeferred,
    timedOut: result.timedOut,
    notWhole: result.notWhole,
    embeddingsLost: result.embeddingsLost,
  });
  const readThrough = result.cursorAdvancedTo;
  const unfinished = (result.slicesDeferred > 0 || lostWork(result))
    && !!readThrough && readThrough !== range.throughMessageId;
  if (!unfinished) {
    await finishExtractionJob(job, ctx, result, { taskLabel: 'episode-fold-range' });
    return;
  }
  await enqueueMemoryExtraction({
    chatId: payload.chatId,
    turnOpenerMessageId: null,
    extractionAnchorMessageId: null,
    connectionProfileId: payload.connectionProfileId,
    pass: 'episode-fold',
    episodeRange: { ...range, afterMessageId: readThrough },
    backfill: true,
  }, { keepWaitingPayload: true });
  logger.debug('[MemoryExtraction] Removed close\'s stretch continues in a follow-up job', {
    jobId: job.id,
    chatId: payload.chatId,
    sceneCloseId: range.sceneCloseId,
    from: readThrough,
    slicesDeferred: result.slicesDeferred,
    timedOut: result.timedOut,
    notWhole: result.notWhole,
    embeddingsLost: result.embeddingsLost,
  });
  // The successor reads what was lost; this job's reads stand, so it does not fail.
  await finishExtractionJob(job, ctx, withoutLoss(result), { taskLabel: 'episode-fold-range' });
}
