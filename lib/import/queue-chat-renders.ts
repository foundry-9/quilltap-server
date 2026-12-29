/**
 * Queue the conversation index of chats whose lines have just been replayed (an
 * import, Continue Elsewhere), so that search finds them without waiting for a
 * turn, a restart or the daily sweep.
 *
 * @module import/queue-chat-renders
 */

import { logger } from '@/lib/logger';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import { getErrorMessage } from '@/lib/error-utils';
import { yieldToEventLoop } from '@/lib/utils/sleep';

const moduleLogger = logger.child({ module: 'import:queue-chat-renders' });

/**
 * One render for each chat, in the backfill lane, behind live work. Call it
 * when the chats' seats and lines are final: the render names the speakers.
 * Never throws, because the chats are in: one that could not be queued is
 * logged, and the daily sweep (`reconcileConversationRendering`) finds it.
 */
export async function queueImportedChatRenders(chatIds: readonly string[]): Promise<void> {
  if (chatIds.length === 0) return;
  let queued = 0;
  for (const chatId of chatIds) {
    try {
      const { isNew } = await enqueueConversationRender({ chatId }, { lane: 'backfill' });
      if (isNew) queued++;
    } catch (error) {
      moduleLogger.warn('Could not queue a replayed chat for conversation search; the daily sweep will', {
        chatId,
        error: getErrorMessage(error),
      });
    }
    await yieldToEventLoop();
  }
  moduleLogger.debug('Queued replayed chats for conversation search', { chats: chatIds.length, queued });
}
