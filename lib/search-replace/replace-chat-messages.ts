/**
 * Replacing text in one chat's messages, with what must follow it.
 *
 * `ChatsRepository.replaceInMessages` rewrites the rows and announces the
 * transcript change; the full-text index follows by trigger. What nothing
 * else does is refresh the conversation archive: `conversation_chunks` is
 * rendered from the messages, and an edited message leaves the rendered text
 * and its vector as they were until the chat's next turn. So every replace
 * over messages goes through {@link replaceInChatMessages}, which queues a
 * fresh render of each chat it changed. The render re-embeds only the chunks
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
import type { MessageReplaceClass, MessageReplaceCounts } from './message-plan';

const log = logger.child({ module: 'search-replace:messages' });

export interface ChatMessageReplaceOutcome {
  counts: MessageReplaceCounts;
  /** Messages rewritten, both classes together. */
  messagesUpdated: number;
  /** Whether a render of the conversation archive was queued (false when nothing changed, or the enqueue failed). */
  renderQueued: boolean;
}

/**
 * Replace the matcher's term in one chat's messages and queue the archive
 * render that brings the chat's chunks and their embeddings up to date.
 */
export async function replaceInChatMessages(
  chatId: string,
  matcher: TextMatcher,
  userId: string,
  classes?: readonly MessageReplaceClass[],
): Promise<ChatMessageReplaceOutcome> {
  const counts = await getRepositories().chats.replaceInMessages(
    chatId,
    matcher.searchText,
    matcher.replaceText,
    { match: matcher.options, ...(classes ? { classes } : {}) },
  );
  const messagesUpdated = counts.spoken.messages + counts.staff.messages;
  if (messagesUpdated === 0) return { counts, messagesUpdated, renderQueued: false };

  let renderQueued = false;
  try {
    // A bulk rewrite is rebuild work: it must not stand ahead of a live turn.
    const queued = await enqueueConversationRender(userId, { chatId }, { lane: 'backfill' });
    renderQueued = true;
    log.debug('Queued an archive render after replacing message text', {
      chatId,
      messagesUpdated,
      jobId: queued.jobId,
      isNew: queued.isNew,
    });
  } catch (error) {
    // The rows are rewritten either way; the chat's next turn renders it.
    log.warn('Could not queue an archive render after replacing message text', {
      chatId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { counts, messagesUpdated, renderQueued };
}
