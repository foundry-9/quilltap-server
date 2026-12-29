/**
 * Chats API v1 — Interrupt Actions
 *
 * POST /api/v1/chats/[id]?action=stop-turn   — hard stop
 * POST /api/v1/chats/[id]?action=raise-hand  — soft interrupt ({ raised })
 *
 * The operator's two ways of cutting in on a running Salon stream. Both act on
 * the in-process registry in `lib/chat/turn-control.ts`; the stream itself
 * does the saving and closing, so these handlers only flip state and (for a
 * stop) wait for the stream to finish putting its partial reply away.
 */

import { logger } from '@/lib/logger';
import { successResponse, type ApiResponse } from '@/lib/api/responses';
import { setHandRaised, stopActiveTurns } from '@/lib/chat/turn-control';
import { pauseForStop } from '@/lib/services/chat-message/stop-pause';
import { raiseHandSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import type { ChatMetadata } from '@/lib/schemas/types';

/**
 * Hard stop. A room with a rotation is paused first — so the chain's next
 * decision, which re-reads the flag, already sees it — and then every open
 * stream for the chat is aborted. Resolves once they have saved what had
 * streamed (bounded), so the client's refetch finds the kept reply.
 */
export async function handleStopTurn(
  chatId: string,
  chat: ChatMetadata,
  { repos }: RequestContext,
): Promise<ApiResponse> {
  const pause = await pauseForStop(repos, chat);

  const result = await stopActiveTurns(chatId);
  logger.info('[Interrupt] Stop handled', {
    chatId,
    paused: pause,
    stopped: result.stopped,
    settled: result.settled,
  });

  return successResponse({ stopped: result.stopped, settled: result.settled, paused: pause });
}

/**
 * Soft interrupt. Raises (or lowers) the operator's hand on the open stream;
 * the next character built to speak is asked whether to yield. `active: false`
 * means nothing was running, so the floor is already the operator's.
 */
export async function handleRaiseHand(
  req: Request,
  chatId: string,
): Promise<ApiResponse> {
  const { raised } = raiseHandSchema.parse(await readJsonBody(req, {}));
  const streams = setHandRaised(chatId, raised);
  logger.info('[Interrupt] Hand state changed', { chatId, raised, streams });
  return successResponse({ raised: raised && streams > 0, active: streams > 0 });
}
