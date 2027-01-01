/**
 * Chats API v1 — Rebuild Summary Action
 *
 * POST /api/v1/chats/[id]?action=rebuild-summary
 *
 * Throws away a chat's running context summary and lets the ordinary fold
 * cadence build a new one from turn 1. The remedy for a summary that has gone
 * wrong — a name the model invented and then carried forward (bug 161) — which
 * until now had no move short of raw SQL.
 *
 * Deliberately *not* the single-shot `forceRegenerate` path: that puts every
 * turn up to the tail floor into one request and will not fit a cheap model's
 * window on a long chat. Clearing the anchor instead means the existing cadence
 * folds FOLD_TURN_BATCH turns at a time, one bounded call per fire, until it is
 * back within FOLD_TRIGGER_DELTA of the head.
 */

import { logger } from '@/lib/logger';
import { badRequest, conflict, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { ROOM_FINISHING_MESSAGE, whatKeepsRoomBusy } from '@/lib/chat/room-busy';
import { withdrawContextSummary } from '@/lib/chat/context-summary';
import { enqueueContextSummary } from '@/lib/background-jobs/queue-service';
import { publishRealtime } from '@/lib/realtime/bus';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata } from '@/lib/schemas/types';

/**
 * Withdraw the running summary, with its whisper and its vault copies, and
 * enqueue a rebuild.
 */
export async function handleRebuildSummary(
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    // An autonomous room in flight owns its own summary cadence; pulling the
    // anchor out from under a running turn loop is the operator's call to make
    // from a paused room, not ours to make mid-run. A turn that outlasts the
    // pause still counts.
    const busy = await whatKeepsRoomBusy(chatId);
    if (busy) {
      logger.info('[Chats v1] Summary rebuild refused: the room is busy', { chatId, busy });
      return conflict(busy === 'running' ? 'Pause the room before rebuilding its summary.' : ROOM_FINISHING_MESSAGE);
    }

    const availableProfiles = await repos.connections.findAll();
    if (availableProfiles.length === 0) {
      return badRequest('No connection profiles available');
    }

    // Same profile precedence as regenerate-title: the cast's own profile when
    // it has one, otherwise whatever is first. The cheap-LLM resolver derives
    // the summariser from it.
    const characterParticipant = chat.participants.find((p) => p.type === 'CHARACTER');
    const participantProfile = characterParticipant?.connectionProfileId
      ? availableProfiles.find((p) => p.id === characterParticipant.connectionProfileId)
      : undefined;
    const connectionProfile = participantProfile ?? availableProfiles[0];

    // Everything goes before the job is queued: a rebuild that is slow or fails
    // must not leave the old summary for a character to read.
    //
    // `lastFullRebuildTurn` is deliberately left where it is. Zeroing it would
    // put the next gate evaluation over T_HARD_TURN_THRESHOLD on any chat past
    // turn 50 and route the rebuild straight into the single-shot path this
    // action exists to avoid.
    await withdrawContextSummary(chat, { resetFullRebuildTurn: false });

    const jobId = await enqueueContextSummary({
      chatId,
      connectionProfileId: connectionProfile.id,
      forceRegenerate: false,
    });

    publishRealtime('chats', chatId);

    logger.info('[Chats v1] Context summary cleared for rebuild', {
      chatId,
      jobId,
      connectionProfileId: connectionProfile.id,
    });

    return successResponse({ success: true, jobId });
  } catch (error) {
    logger.error(
      '[Chats v1] Failed to rebuild context summary',
      { chatId },
      error instanceof Error ? error : new Error(String(error))
    );
    return serverError('Failed to rebuild the summary');
  }
}
