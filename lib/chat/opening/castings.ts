/**
 * The chats being cast at this moment, so that an opening can wait for its
 * chat's casting to end.
 *
 * `castChat` creates the row and marks it `'pending'` before it is done with
 * it: a continuation's history goes in line by line, with a turn of the event
 * loop between batches, and those who arrive in disguise are told after that. The
 * chat is in every list from the first of those turns on, and whoever opens it
 * starts its opening. The opening waits here, whoever asked for it (the Salon,
 * a send, `?action=open`, an autonomous room's run start), or its staff rows
 * would land in the middle of the copied history (`run.ts`).
 *
 * Casting must never run or await an opening: each would wait for the other.
 *
 * Server process only, as casting and the opening are.
 *
 * @module chat/opening/castings
 */

import { logger } from '@/lib/logger'
import { createSingleFlight } from '@/lib/utils/single-flight'

const castings = createSingleFlight<void>('chat.castings')

/**
 * Do the part of a casting that follows the row's creation, and hold the
 * chat's opening until it has ended, well or badly.
 */
export function whileCasting<T>(chatId: string, work: () => Promise<T>): Promise<T> {
  const working = work()
  const ended = () => undefined
  void castings.run(chatId, () => working.then(ended, ended))
  return working
}

/** Wait for this chat's casting to end, if it is being cast. Never throws. */
export async function waitForCasting(chatId: string): Promise<void> {
  const casting = castings.peek(chatId)
  if (!casting) return
  logger.debug('[Opening] Waiting for the chat to be cast', { chatId })
  const since = Date.now()
  await casting
  logger.debug('[Opening] The chat is cast; going on', { chatId, waitedMs: Date.now() - since })
}
