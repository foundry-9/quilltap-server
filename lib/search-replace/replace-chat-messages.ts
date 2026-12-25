/**
 * Replacing text in one chat's messages, with what must follow it.
 *
 * `ChatsRepository.replaceInMessages` rewrites the rows and announces the
 * transcript change; the full-text index follows by trigger. What nothing
 * else does is refresh the conversation archive: `conversation_chunks` is
 * rendered from the messages, and an edited message leaves the rendered text
 * and its vector as they were until the chat's next turn. So every replace
 * over messages goes through {@link replaceInChatMessages}, which queues a
 * fresh render of each chat it changed, one it changed only in part included.
 * The render re-embeds only the chunks
 * whose text is now different.
 *
 * Parent-process only (the repository method reports what it changed).
 *
 * @module search-replace/replace-chat-messages
 */

import { getRepositories } from '@/lib/repositories/factory';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import { logger } from '@/lib/logger';
import type { TextMatcher } from './text-matcher';
import {
  countMessagesReplaced,
  PartialMessageReplaceError,
  type MessageReplaceClass,
  type MessageReplaceCounts,
} from './message-plan';
import { getErrorMessage } from '@/lib/error-utils';

const log = logger.child({ module: 'search-replace:messages' });

export interface ChatMessageReplaceOutcome {
  counts: MessageReplaceCounts;
  /** Messages rewritten, both classes together. */
  messagesUpdated: number;
  /** Whether a render of the conversation archive was queued (false when nothing changed, or the enqueue failed). */
  renderQueued: boolean;
}

/**
 * Queue the archive render for a chat whose messages were rewritten. Never
 * throws: the rows are rewritten either way, and the chat's next turn renders it.
 */
async function queueRender(chatId: string, messagesUpdated: number): Promise<boolean> {
  try {
    // A bulk rewrite is rebuild work: it must not stand ahead of a live turn.
    const queued = await enqueueConversationRender({ chatId }, { lane: 'backfill' });
    log.debug('Queued an archive render after replacing message text', {
      chatId,
      messagesUpdated,
      jobId: queued.jobId,
      isNew: queued.isNew,
    });
    return true;
  } catch (error) {
    log.warn('Could not queue an archive render after replacing message text', {
      chatId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Replace the matcher's term in one chat's messages and queue the archive
 * render that brings the chat's chunks and their embeddings up to date.
 *
 * @throws PartialMessageReplaceError when the replace failed after some rows
 *   were written. Their render has been queued by then (`renderQueued` says
 *   whether it was), and `counts` says how many there were (#1078).
 */
export async function replaceInChatMessages(
  chatId: string,
  matcher: TextMatcher,
  classes?: readonly MessageReplaceClass[],
): Promise<ChatMessageReplaceOutcome> {
  let counts: MessageReplaceCounts;
  try {
    counts = await getRepositories().chats.replaceInMessages(
      chatId,
      matcher.searchText,
      matcher.replaceText,
      { match: matcher.options, ...(classes ? { classes } : {}) },
    );
  } catch (error) {
    if (error instanceof PartialMessageReplaceError) {
      error.renderQueued = await queueRender(chatId, error.messagesUpdated);
    }
    throw error;
  }
  const messagesUpdated = countMessagesReplaced(counts);
  const renderQueued = messagesUpdated > 0 && await queueRender(chatId, messagesUpdated);
  return { counts, messagesUpdated, renderQueued };
}
