/**
 * A note on a message is filed by the number the conversation shows it under.
 * The versions a regenerate replaced are not shown and keep their numbers, so
 * the last message's number can be past the count of messages.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { executeUpsertAnnotationTool } from '@/lib/tools/handlers/upsert-annotation-handler'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))

const upsert = jest.fn(async () => undefined)
const row = (id: string, role: string, second: number, swipeIndex?: number) => ({
  type: 'message', id, role, content: `Line ${id}.`, attachments: [], createdAt: `2026-01-01T10:00:0${second}.000Z`,
  ...(swipeIndex === undefined ? {} : { swipeGroupId: 'group', swipeIndex }),
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: async () => ({ id: 'chat-1', title: 'A chat', participants: [], createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:00:00.000Z' }),
      getMessages: async () => [row('a', 'USER', 1), row('b', 'ASSISTANT', 2, 0), row('c', 'ASSISTANT', 2, 1), row('d', 'USER', 3)],
    },
    characters: { findByIdRaw: async () => null },
    conversationAnnotations: { findUnseatedByName: async () => null, upsert },
  } as never)
})

const note = (message_index: number) =>
  executeUpsertAnnotationTool({ message_index, content: 'Worth remembering.' }, { userId: 'u', chatId: 'chat-1', characterName: 'Mara' } as never)

it('takes a note on the last message, whose number is past the count', async () => {
  expect(await note(3)).toMatchObject({ success: true, message_index: 3 })
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ messageIndex: 3 }))
})

it('refuses a note on a replaced version, and one past the end', async () => {
  expect(await note(1)).toMatchObject({ success: false, error: expect.stringContaining('replaced by a newer version') })
  expect(await note(4)).toMatchObject({ success: false, error: expect.stringContaining('0-3') })
  expect(upsert).not.toHaveBeenCalled()
})
