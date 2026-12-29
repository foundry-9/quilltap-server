/**
 * The model is told that the full context will come only when the flag that
 * brings it was stored. Null says that the chat has gone; in the job child the
 * write is buffered and answers undefined.
 */

import { useFakeRepositories } from '../../../helpers/fake-repositories'
import { executeRequestFullContextTool } from '@/lib/tools/handlers/request-full-context-handler'

const ask = () => executeRequestFullContextTool({}, { chatId: 'chat-1' })

it('says so for a chat that has gone', async () => {
  useFakeRepositories({ chats: { update: async () => null } })
  expect(await ask()).toMatchObject({ success: false })
})

it('takes a write that the job child buffers for done', async () => {
  const { result, writes } = await useFakeRepositories().inJobChild(ask)
  expect(result).toMatchObject({ success: true })
  expect(writes).toHaveLength(1)
})
