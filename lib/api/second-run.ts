/**
 * One run at a time in a conversation.
 *
 * A send opens a run that writes the conversation's next lines. A second one
 * beside it would answer without the first one's words and, in a room, draw
 * from the same rotation and queue. So each send route asks here, with nothing
 * awaited between the answer and the stream it opens, and answers 409 when a
 * run is open.
 *
 * What waits its turn is not asked: an operator's whisper goes after the runs
 * already open (`waitForEarlierTurns`), a request to open a chat joins the
 * opening that runs, and a send made during an opening waits for it
 * (`hasRunToWaitFor` does not count an opening). A regenerate waits for nothing,
 * so it is refused beside an opening too.
 *
 * @module lib/api/second-run
 */

import { errorResponse, type ApiResponse } from '@/lib/api/responses'
import { hasRunToWaitFor, isRunOpen, RUN_OPEN_CODE, RUN_OPEN_MESSAGE } from '@/lib/chat/turn-control'
import { logger } from '@/lib/logger'

/** The refusal of a send that would start a second run beside an open one, or null when it may go. */
export function refuseSecondRun(chatId: string): ApiResponse | null {
  return hasRunToWaitFor(chatId) ? refusal(chatId) : null
}

/** The refusal of a regenerate asked for while any run is open, an opening included. */
export function refuseRegenerateBesideRun(chatId: string): ApiResponse | null {
  return isRunOpen(chatId) ? refusal(chatId) : null
}

function refusal(chatId: string): ApiResponse {
  logger.info('[TurnControl] Request refused: a run is already open', { chatId })
  return errorResponse(RUN_OPEN_MESSAGE, 409, { code: RUN_OPEN_CODE })
}
