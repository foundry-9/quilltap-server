/**
 * The numbers beside a conversation in the lists of the Brahma Console, the
 * help chat and Calliope: how many messages it holds, and how many files they
 * name.
 *
 * Both are counted in SQL, so a list reads no transcript, however long its
 * conversations are. Both throw when they cannot be counted: a conversation
 * whose messages cannot be read is not an empty one.
 *
 * @module lib/console-engine/conversation-list
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { RepositoryContainer } from '@/lib/repositories/factory'

const logger = createServiceLogger('ConsoleConversationList')

type CountReads = { chats: Pick<RepositoryContainer['chats'], 'countMessagesByChatIds' | 'countAttachmentsByChatIds'> }

/** A conversation as a list shows it. */
export interface ListedConversation<C> {
  chat: C
  /** Every stored event, system events included. */
  messageCount: number
  /** How many different files its messages name. */
  attachmentCount: number
}

/**
 * Each of these conversations with its two counts, in the order given. One
 * query for the messages and one for the files, however many conversations.
 *
 * @throws when either cannot be counted
 */
export async function listConversations<C extends { id: string }>(
  chats: readonly C[],
  repos: CountReads,
): Promise<ListedConversation<C>[]> {
  const ids = chats.map((chat) => chat.id)
  const [messages, attachments] = await Promise.all([
    repos.chats.countMessagesByChatIds(ids),
    repos.chats.countAttachmentsByChatIds(ids),
  ])
  logger.debug('Conversations listed', { conversations: ids.length })
  return chats.map((chat) => ({
    chat,
    messageCount: messages.get(chat.id) ?? 0,
    attachmentCount: attachments.get(chat.id) ?? 0,
  }))
}
