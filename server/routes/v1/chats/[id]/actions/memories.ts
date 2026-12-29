/**
 * Chats API v1 - Memory Actions
 *
 * - queue-memories: enqueues one MEMORY_EXTRACTION turn job for every turn of
 *   the chat (`listExtractionTurns`). Each job rebuilds its turn transcript at
 *   execution time and runs the turn passes. Up to two more jobs read the
 *   chat for what the characters learned about each other and for the episodes
 *   of its folded part (`enqueueWholeChatCatchups`); the answer does not count them. Nothing is
 *   wiped (the import wizard's first extraction).
 *
 * - reextract-memories: the "Re-extract memories" buttons (#242). Checks the
 *   extraction profile and the turns first and refuses before touching
 *   anything; only then enqueues MEMORY_REGENERATE_CHAT, which wipes the
 *   chat's extracted rows (`retireChatMemories`, sparing manual, cold,
 *   scene-close and digest rows and what `planMemoryRebuild` keeps), clears the fold cursors and re-enqueues every turn.
 *
 * - extract-memories-dry-run: runs the chat through the extraction pipeline
 *   with `dryRun: true` (`runExtractionDryRun`) — every turn, then both fold
 *   passes over the history a regenerate would rebuild — and streams NDJSON
 *   progress. Nothing is written; admission decides and reports. Used by the
 *   `quilltap dev memory-diff` developer tool.
 */

import { requestUrl } from '@/lib/api/request-url';
import { summaryReaders } from '@/lib/chat/context/seat-reach';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, successResponse, type ApiResponse } from '@/lib/api/responses';
import { enqueueMemoryExtractionBatch, enqueueMemoryRegenerateChat, ensureProcessorRunning } from '@/lib/background-jobs';
import {
  buildExtractionContext,
  ExtractionContextError,
  memoryCursorStore,
  resolveChatExtractionProfileId,
  runExtractionDryRun,
  toExtractedCandidate,
} from '@/lib/memory/extraction';
import { damagedMemorySettingRefusal, readExtractionSettings } from '@/lib/memory/settings';
import { listExtractionTurns, loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript';
import { planMemoryRebuild } from '@/lib/scene-close/regenerate';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { enqueueWholeChatCatchups } from '@/lib/background-jobs/maintenance/fold-catchup';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { runStoppable, throwIfRunStopped } from '@/lib/process/stoppable-runs';
import { publicErrorMessage } from '@/lib/public-error-text';

/** The connection profile a chat's extraction runs against (`resolveChatExtractionProfileId`). */
function resolveExtractionProfileId(chat: ChatMetadata, ctx: RequestContext): Promise<string | null> {
  return resolveChatExtractionProfileId(chat);
}

/**
 * Why a chat cannot be extracted from right now, or the profile and turns it
 * would be extracted with. Shared by queue-memories and reextract-memories so
 * both refuse on the same grounds.
 */
async function prepareExtraction(
  chatId: string,
  chat: ChatMetadata,
  ctx: RequestContext,
): Promise<
  | {
      ok: true;
      connectionProfileId: string;
      turns: ReturnType<typeof listExtractionTurns>;
      /** The end of the transcript the turns were listed from. */
      lastMessageId: string | null;
    }
  | { ok: false; response: ApiResponse }
> {
  let connectionProfileId: string | null;
  try {
    // What every job reads first. The profile may come from the same settings.
    await readExtractionSettings();
    connectionProfileId = await resolveExtractionProfileId(chat, ctx);
  } catch (error) {
    const refusal = damagedMemorySettingRefusal(error);
    if (!refusal) throw error;
    logger.warn('[Chats v1] A setting that extraction goes by is damaged; nothing queued', { chatId, error: getErrorMessage(error) });
    return { ok: false, response: errorResponse(refusal, 409) };
  }
  if (!connectionProfileId) {
    logger.warn('[Chats v1] No connection profile for memory extraction', { userId: ctx.user.id, chatId });
    return {
      ok: false,
      response: badRequest('No connection profile available for memory extraction. Give a seat a profile or set a cheap LLM profile in settings.'),
    };
  }

  const messages = await loadChatMessageEvents(chatId);
  const turns = listExtractionTurns(messages, chat.chatType);
  if (turns.length === 0) {
    return {
      ok: false,
      response: badRequest(
        chat.chatType === 'autonomous'
          ? 'No assistant messages found in this chat — nothing to extract memories from.'
          : 'No messages found in this chat — nothing to extract memories from.',
      ),
    };
  }

  return { ok: true, connectionProfileId, turns, lastMessageId: messages.at(-1)?.id ?? null };
}

/**
 * Wipe a chat's extracted memories and rebuild them (#242).
 *
 * Everything that can refuse is checked here, in the request, before the wipe
 * is queued: a missing extraction profile or a chat with no turns is a 400, a
 * damaged setting that the jobs go by a 409, and no memory is touched. The wipe and the re-enqueue then happen together in
 * MEMORY_REGENERATE_CHAT, so a delete can never land without its rebuild.
 */
export async function handleReextractMemories(
  _req: Request,
  chatId: string,
  chat: ChatMetadata,
  ctx: RequestContext,
): Promise<ApiResponse> {
  const prepared = await prepareExtraction(chatId, chat, ctx);
  if (!prepared.ok) return prepared.response;

  const jobId = await enqueueMemoryRegenerateChat({
    chatId,
    connectionProfileId: prepared.connectionProfileId,
  });
  ensureProcessorRunning();

  logger.info('[Chats v1] Queued memory re-extraction', {
    chatId,
    jobId,
    chatType: chat.chatType ?? null,
    turnCount: prepared.turns.length,
  });

  return successResponse({
    success: true,
    chatId,
    jobId,
    turnCount: prepared.turns.length,
  });
}

/**
 * Queue per-turn memory extraction jobs for every USER message in the chat.
 *
 * The legacy version of this action accepted `characterId` / `characterName` /
 * `messagePairs` to scope the rerun to a specific character. Under the
 * per-turn model, each job covers the whole turn (every character that
 * spoke), so character scoping no longer applies — the legacy fields are
 * still accepted by the schema but ignored here.
 */
export async function handleQueueMemories(
  _req: Request,
  chatId: string,
  chat: ChatMetadata,
  ctx: RequestContext,
): Promise<ApiResponse> {
  const prepared = await prepareExtraction(chatId, chat, ctx);
  if (!prepared.ok) return prepared.response;
  const { connectionProfileId, turns: batchEntries, lastMessageId } = prepared;

  logger.info('[Chats v1] Queueing per-turn memory extraction jobs', {
    chatId,
    chatType: chat.chatType ?? null,
    turnCount: batchEntries.length,
  });

  const jobIds = await enqueueMemoryExtractionBatch(
    chatId,
    connectionProfileId,
    batchEntries,
  );
  await enqueueWholeChatCatchups({ chatId, connectionProfileId, lastMessageId });

  ensureProcessorRunning();

  return successResponse({
    success: true,
    jobCount: jobIds.length,
    chatId,
    turnCount: batchEntries.length,
  });
}

/**
 * Run the chat through the extraction pipeline without writing anything,
 * streaming NDJSON progress events to the client.
 *
 * Wire format (one JSON object per line):
 *   { "type": "start", "chatId": "...", "turnCount": N, "concurrency": C }
 *   { "type": "candidate", "turnIndex": i, ...ExtractedCandidate }
 *   { "type": "turn", "index": i, "total": N, "sourceMessageId": "...",
 *     "candidatesAdded": K, "debugLogs": [...] }
 *   { "type": "turn-error", "index": i, "error": "..." }
 *   { "type": "candidate", "turnIndex": null, "foldPass": "other-fold", ...ExtractedCandidate }
 *   { "type": "fold", "pass": "other-fold" | "episode-fold", "slices": S,
 *     "skippedReason": null, "candidatesAdded": K, "debugLogs": [...] }
 *   { "type": "done", "totalCandidates": M }
 *
 * Each candidate carries `extractionPass` (its provenance) and `decision`
 * (what admission would do: insert, reinforce, absorb, …).
 *
 * No auth scoping beyond the route's existing authenticated middleware —
 * Quilltap is single-user per instance and this is a developer tool.
 */
export async function handleExtractMemoriesDryRun(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  ctx: RequestContext,
): Promise<ApiResponse> {
  const { user } = ctx;
  const connectionProfileId = await resolveExtractionProfileId(chat, ctx);

  if (!connectionProfileId) {
    return badRequest('No connection profile available for memory extraction. Give a seat a profile or set a cheap LLM profile in settings.');
  }

  // Bounded turn-parallelism. Defaults to 4: enough to give a noticeable
  // speedup against cloud providers without crushing a local Ollama. Cap
  // at 32 to keep the cheap-LLM provider from drowning even when the user
  // explicitly asks for more.
  const concurrencyParam = requestUrl(req).searchParams.get('concurrency');
  let concurrency = 4;
  if (concurrencyParam !== null) {
    const parsed = Number.parseInt(concurrencyParam, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return badRequest('concurrency must be a positive integer');
    }
    concurrency = Math.min(parsed, 32);
  }

  // The live pipeline's own context, in dry-run mode: same profile, same
  // route, same clock, same project and summary, autonomous rooms included.
  // It keeps what a regenerate keeps, from the same reads: a failed one stops it.
  const plan = await withStrictRepositoryFailures(async () =>
    planMemoryRebuild(chat, await loadChatMessageEvents(chatId)));
  let extraction;
  try {
    extraction = await buildExtractionContext(chatId, user.id, {
      chat,
      connectionProfileId,
      summaryReaders,
      dryRun: true,
      backfill: true,
      cursors: memoryCursorStore(chatId, plan.resumeAfterMessageId ? { 'episode-fold': plan.resumeAfterMessageId } : {}),
    });
  } catch (error) {
    if (error instanceof ExtractionContextError) return badRequest(error.message);
    throw error;
  }

  logger.info('[Chats v1] Streaming dry-run memory extraction', {
    chatId,
    concurrency,
    connectionProfileId,
    projectId: extraction.project.id,
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Defensive write: a controller closed mid-flight (client disconnect,
      // response timeout, dev-server reload) would otherwise throw on every
      // subsequent enqueue, cascade through the per-turn catch, and re-throw
      // out of the outer catch — flooding the logs with misleading
      // "Controller is already closed" turn failures. Tracking `closed` lets
      // the loop bail instead of running 30-60 s of LLM passes for output
      // that nobody will ever read.
      let closed = false;
      const send = (obj: unknown): boolean => {
        if (closed) return false;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
          return true;
        } catch {
          closed = true;
          return false;
        }
      };

      // Heartbeat keeps the response from going quiet during the first turn's
      // LLM passes. Without it the underlying socket can be torn down before
      // the first `candidate`/`turn` event ever fires.
      const heartbeat = setInterval(() => {
        send({ type: 'ping', t: Date.now() });
      }, 5000);

      try {
        let turnCount = 0;
        const { candidates } = await runStoppable('memory-dry-run', async (stopSignal) => {
          const result = await runExtractionDryRun(extraction, {
            concurrency,
            wipeKeepIds: plan.keepIds,
            hooks: {
              isCancelled: () => closed || stopSignal.aborted,
              onStart: (count) => {
                turnCount = count;
                send({ type: 'start', chatId, turnCount: count, concurrency });
              },
              onTurn: (index, total, result) => {
                const turnCandidates = result.admitted.map(toExtractedCandidate);
                for (const candidate of turnCandidates) send({ type: 'candidate', turnIndex: index, ...candidate });
                send({
                  type: 'turn',
                  index,
                  total,
                  sourceMessageId: result.sourceMessageId,
                  candidatesAdded: turnCandidates.length,
                  debugLogs: result.debugLogs,
                });
              },
              onTurnError: (index, total, sourceMessageId, error) => {
                send({ type: 'turn-error', index, total, sourceMessageId, error });
              },
              onFold: (pass, result) => {
                const foldCandidates = result.admitted.map(toExtractedCandidate);
                for (const candidate of foldCandidates) send({ type: 'candidate', turnIndex: null, foldPass: pass, ...candidate });
                send({
                  type: 'fold',
                  pass,
                  slices: result.slices,
                  skippedReason: result.skippedReason ?? null,
                  candidatesAdded: foldCandidates.length,
                  debugLogs: result.debugLogs,
                });
              },
            },
          });
          throwIfRunStopped();
          return result;
        }, {
          close: () => {
            closed = true;
            controller.close();
          },
        });
        logger.debug('[Chats v1] Dry-run stream finished', { chatId, turnCount, candidates });
        if (!closed) send({ type: 'done', totalCandidates: candidates });
      } catch (err) {
        if (!closed) {
          const message = publicErrorMessage(err);
          logger.error('[Chats v1] Dry-run stream failed', { chatId }, toError(err));
          send({ type: 'fatal', error: message });
        }
      } finally {
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
