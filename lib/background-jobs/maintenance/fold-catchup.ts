/**
 * Fold-pass catch-up sweep (memory refactor §3.7)
 *
 * The two fold-grain extraction passes run on the fold cadence, reading a
 * bounded number of slices per run. Short chats never fold, and a chat that
 * went quiet leaves its backlog unread; either way the pass's cursor is
 * behind. For each pass this sweep finds chats idle for more than two hours
 * whose cursor is behind (`findFoldCatchupCandidates`) and enqueues one
 * MEMORY_EXTRACTION job (`pass: 'other-fold' | 'episode-fold'`) per chat; each
 * job continues itself until the backlog is read. The LLM work runs in the job
 * child like every other extraction, not inline in the maintenance tick.
 *
 * Bounded: at most `FOLD_CATCHUP_MAX_CHATS` jobs per pass per sweep; the rest
 * are logged and left for the next one.
 *
 * One chain per chat and pass: a chat with a catch-up of that pass already
 * queued or running — the sweep's own job or a continuation — is skipped, so
 * two jobs never read the same slices from the same cursor (bug 232).
 *
 * {@link enqueueWholeChatCatchups} is the by-hand form for one chat, whatever
 * its age. It keeps the same rule, and has no two idle hours to keep it apart
 * from a summary fold, so it waits for one running in this process.
 */

import { logger } from '@/lib/logger';
import { combineExtractions } from '../definitions/memory';
import { isProcessorRunning, wakeProcessor } from '../processor';
import { enqueueMemoryExtraction, memoryExtractionPassOf, type MemoryExtractionPayload } from '../queue-service';
import { getRepositories } from '@/lib/repositories/factory';
import { QUEUED_OR_RUNNING } from '@/lib/schemas/job-status-sets';
import type { BackgroundJob, ChatMetadata } from '@/lib/schemas/types';
import { getMemoryExtractionModeSettings } from '@/lib/instance-settings';
import type { ExtractionCursorMap, FoldCursorPass } from '@/lib/schemas/memory-extraction-cursor.types';
import { findFoldCatchupCandidates, FOLD_CATCHUP_MAX_CHATS } from '@/lib/memory/extraction';
import { isContextSummaryFoldInFlight, whenContextSummaryFoldsSettled } from '@/lib/chat/context-summary';
import { runDetached } from '@/lib/process/stoppable-runs';
import { getErrorMessage, toError } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'maintenance.fold-catchup' });

/**
 * When a catch-up queued beside a running summary fold comes due if nothing
 * brings it forward, as after a restart that ended the fold.
 */
const FOLD_WAIT_MS = 60 * 60 * 1000;

export interface FoldCatchupSweepSummary {
  /** Chats a catch-up job was enqueued for. */
  enqueued: number;
  /** Eligible chats beyond the per-sweep cap, left for the next sweep. */
  deferred: number;
}

/** Chats (by user) with a catch-up of `pass` queued or running. */
async function chatsWithCatchupInFlight(pass: FoldCursorPass, userIds: Iterable<string>): Promise<Set<string>> {
  const repos = getRepositories();
  const chatIds = new Set<string>();
  for (const userId of userIds) {
    // Every queued or running extraction, uncapped: a newest-first window
    // would hide the oldest chains behind a backlog. A failed read throws.
    const active = await repos.backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', ['PENDING', 'PROCESSING']);
    for (const job of active) {
      const payload = job.payload as unknown as MemoryExtractionPayload;
      if (memoryExtractionPassOf(payload) === pass) chatIds.add(payload.chatId);
    }
  }
  return chatIds;
}

export async function enqueueFoldCatchups(
  pass: FoldCursorPass,
  options: {
    now?: number;
    limit?: number;
    chats?: readonly ChatMetadata[];
    cursors?: ReadonlyMap<string, ExtractionCursorMap>;
  } = {},
): Promise<FoldCatchupSweepSummary> {
  const limit = options.limit ?? FOLD_CATCHUP_MAX_CHATS;
  const { candidates, deferred } = await findFoldCatchupCandidates(pass, {
    now: options.now,
    limit,
    chats: options.chats,
    cursors: options.cursors,
  });

  let inFlight = new Set<string>();
  if (candidates.length > 0) {
    try {
      inFlight = await chatsWithCatchupInFlight(pass, new Set(candidates.map(c => c.userId)));
    } catch (error) {
      // Without the job list the enqueue dedupe still stops an identical job.
      moduleLogger.warn('Could not read in-flight jobs; relying on the enqueue dedupe', {
        pass,
        error: getErrorMessage(error),
      });
    }
  }

  let enqueued = 0;
  let alreadyRunning = 0;
  for (const candidate of candidates) {
    if (inFlight.has(candidate.chatId)) {
      alreadyRunning++;
      moduleLogger.debug('Catch-up already queued or running for chat; not starting another', {
        pass,
        chatId: candidate.chatId,
      });
      continue;
    }
    try {
      await enqueueMemoryExtraction({
        chatId: candidate.chatId,
        turnOpenerMessageId: null,
        extractionAnchorMessageId: candidate.anchorMessageId,
        connectionProfileId: candidate.connectionProfileId,
        pass,
      });
      enqueued++;
      moduleLogger.debug('Enqueued fold catch-up', { pass, chatId: candidate.chatId, anchor: candidate.anchorMessageId });
    } catch (error) {
      moduleLogger.warn('Failed to enqueue fold catch-up', {
        pass,
        chatId: candidate.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  if (deferred > 0) {
    moduleLogger.info('Fold catch-up capped; remaining chats wait for the next sweep', { pass, enqueued, alreadyRunning, deferred, limit });
  } else {
    moduleLogger.debug('Fold catch-up sweep done', { pass, enqueued, alreadyRunning });
  }
  return { enqueued, deferred };
}

/**
 * The catch-up of `pass` that is queued, running or waiting for its retry for
 * one chat, one that has not started before the others. The job that rewrites
 * the episodes of one reopened scene (`episodeRange`) is not one: it neither
 * reads nor moves the cursor. An unreadable queue counts as none, as in the sweep.
 */
async function catchupInFlight(pass: FoldCursorPass, chatId: string): Promise<BackgroundJob | null> {
  try {
    const active = await getRepositories().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', QUEUED_OR_RUNNING, {
      payloadField: 'chatId',
      payloadValue: chatId,
    });
    const ofPass = active.filter(job => {
      const payload = job.payload as unknown as MemoryExtractionPayload;
      return memoryExtractionPassOf(payload) === pass && !payload.episodeRange;
    });
    return ofPass.find(job => job.status === 'PENDING') ?? ofPass[0] ?? null;
  } catch (error) {
    moduleLogger.warn('Could not read in-flight jobs; relying on the enqueue dedupe', {
      pass,
      chatId,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Make a catch-up queued for later due once the chat's running fold has ended.
 * The queue is woken only if it runs: the operator may have stopped it since.
 */
function makeDueAfterFold(jobId: string, pass: FoldCursorPass, chatId: string): void {
  runDetached('fold-catchup-wait', async () => {
    await whenContextSummaryFoldsSettled(chatId);
    const due = await getRepositories().backgroundJobs.makeDueNow(jobId);
    moduleLogger.debug('The summary fold a catch-up waited for has ended', { pass, chatId, jobId, due });
    if (due && isProcessorRunning()) wakeProcessor();
  });
}

/** A chat read by hand, and the profile and transcript end its turns were queued with. */
interface WholeChat {
  chatId: string;
  connectionProfileId: string;
  lastMessageId: string | null;
}

/** One pass of {@link enqueueWholeChatCatchups}. Never throws. */
async function enqueueWholeChatCatchup(pass: FoldCursorPass, chat: WholeChat): Promise<void> {
  const { chatId, connectionProfileId, lastMessageId } = chat;
  try {
    const readByTurns = pass === 'other-fold' && (await getMemoryExtractionModeSettings()).otherPass === 'turn';
    const inFlight = readByTurns || !lastMessageId ? null : await catchupInFlight(pass, chatId);
    const waiting = inFlight?.status === 'PENDING' ? inFlight.payload as unknown as MemoryExtractionPayload : null;
    const asked = { connectionProfileId, ignoreIdle: true, backfill: true };
    // Asked for with its own payload, the waiting one is the job the enqueue
    // merges this into: a continuation's key is its cursor.
    const joining = waiting && { ...waiting, ...asked };
    const gains = waiting && joining && combineExtractions(joining, waiting);
    if (readByTurns || !lastMessageId || (inFlight && !gains)) {
      moduleLogger.debug('No catch-up queued with the turns of a chat', { pass, chatId, readByTurns, lastMessageId, inFlight: inFlight?.id });
      return;
    }
    const foldRunning = isContextSummaryFoldInFlight(chatId);
    const jobId = await enqueueMemoryExtraction(joining ?? {
      chatId,
      turnOpenerMessageId: null,
      extractionAnchorMessageId: lastMessageId,
      pass,
      ...asked,
    }, foldRunning ? { scheduledAt: new Date(Date.now() + FOLD_WAIT_MS) } : undefined);
    if (foldRunning) makeDueAfterFold(jobId, pass, chatId);
    moduleLogger.debug('Enqueued a catch-up with the turns of a chat', { pass, chatId, anchor: lastMessageId, jobId, foldRunning, joinedWaiting: !!waiting });
  } catch (error) {
    moduleLogger.error('Could not queue a catch-up of a chat; its turns are queued without it', { pass, chatId }, toError(error));
  }
}

/**
 * The other half of reading a whole chat for memories by hand
 * (`enqueueMemoryExtractionBatch` is the turns): one catch-up of each fold
 * pass, as a regenerate queues. `other-fold` writes what the characters learned
 * about each other, and is not needed when each turn already reads for that
 * (`otherPass: 'turn'`); `episode-fold` writes the episodes of the folded part.
 *
 * The sweep above leaves out a chat that has been quiet for
 * `FOLD_CATCHUP_LOOKBACK_MS`, as an imported one often is, and the fold that
 * titles an import reads at most `FOLD_MAX_SLICES_PER_JOB` slices for each
 * pass, and never the last turns. Episodes stop at the summary's end, so a chat
 * that has never been folded gets none from here: its job finds nothing to do.
 *
 * No second chain starts beside a queued or running one of the same pass: that
 * one reads on from the same cursor. Asking again once it is done starts a new
 * one, which reads what is past the cursor. A queued one takes this request's
 * connection profile, since the latest request wins, and `ignoreIdle` and
 * `backfill` if it is the sweep's and has neither (`combineExtractions`), so it
 * reads to the chat's end. A running one, or one that waits for its retry, keeps
 * its own payload: the sweep's then leaves the rest to the fold when the chat is
 * in use again.
 *
 * A summary fold of the chat reads from those cursors too, and says how far
 * episodes may go only once it has stored its summary. While one runs in this
 * process, the jobs are queued for later and made due when the fold ends, so
 * they read only what the fold left. A fold in the job child is not seen here,
 * nor is one still running after {@link FOLD_WAIT_MS}.
 *
 * Never throws, and one pass that cannot be queued does not stop the other. The
 * turns are queued by now, and a failure would have the person ask again and
 * queue them twice; it is logged as an error.
 */
export async function enqueueWholeChatCatchups(chat: WholeChat): Promise<void> {
  await enqueueWholeChatCatchup('other-fold', chat);
  await enqueueWholeChatCatchup('episode-fold', chat);
}
