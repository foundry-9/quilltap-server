/**
 * A render removes a chat's search chunks only when the chat has no lines
 * (refactor 5.1, S13.P3).
 *
 * `getMessages` answers an empty list when the read fails, and the handler
 * asked the chat's stored `messageCount` whether to believe it. That number can
 * be zero for the same reason. Reads fail here as the real ones do, over a
 * connection that does not answer.
 */

import { handleConversationRender } from '@/lib/background-jobs/handlers/conversation-render'
import type { ChatEvent } from '@/lib/schemas/types'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const CHAT_ID = '00000000-0000-4000-8000-00000000c0a7'
const job = { id: 'job-1', type: 'CONVERSATION_RENDER', priority: 0, payload: { chatId: CHAT_ID } } as never

let repos: FakeRepositories

/** A chat with one stored chunk, whose row says it has `messageCount` lines. */
function chatThatCounts(messageCount: number) {
  repos = useFakeRepositories({
    chats: {
      findById: async () => ({ id: CHAT_ID, title: 'The regatta', participants: [], messageCount }) as never,
      getMessages: async () => [] as ChatEvent[],
    },
    conversationChunks: {
      findByChatId: async () => [{ id: 'chunk-0', interchangeIndex: 0, content: 'The first race' }] as never,
      deleteByIdsForChat: async () => 1 as never,
    },
    embeddingStatus: { deleteByEntityIds: async () => 1 as never },
  })
}

const removed = () => repos.mocks.conversationChunks.deleteByIdsForChat

it('keeps the chunks, and fails to be tried again, when neither the lines nor their count can be read', async () => {
  chatThatCounts(0)
  repos.failReads('chats', 'getMessages', 'getMessageCount')

  await handleConversationRender(job).catch((error: Error) => expect(error.message).toMatch(/disk I\/O error/))

  expect(removed()).not.toHaveBeenCalled()
  await expect(handleConversationRender(job)).rejects.toThrow(/disk I\/O error/)
})

it('keeps the chunks when the lines cannot be read and the chat has some, whatever its row says', async () => {
  chatThatCounts(0)
  repos.failReads('chats', 'getMessages')
  repos.mocks.chats.getMessageCount.mockResolvedValue(3)

  await handleConversationRender(job)

  expect(removed()).not.toHaveBeenCalled()
})

it('removes the chunks of a chat that has no lines, whatever its row says', async () => {
  chatThatCounts(4)
  repos.mocks.chats.getMessageCount.mockResolvedValue(0)

  const { writes } = await repos.inJobChild(() => handleConversationRender(job))

  expect(writes.map((write) => JSON.stringify(write)).join()).toMatch(/deleteByIdsForChat.*chunk-0.*deleteByEntityIds/)
})
