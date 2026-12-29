/**
 * "Refresh Conversation Archive" says how many of a character's conversations
 * could not be queued, and fails when none could (L362). The failures used to
 * be swallowed, and a refresh that queued nothing was reported as done.
 */

import { enqueueConversationRender } from '@/lib/background-jobs/queue-service'
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures'
import { logger } from '@/lib/logger'
import { handlePost } from '@/server/routes/v1/characters/[id]/handlers/post'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueConversationRender: jest.fn() }))

const CHAR_ID = '00000000-0000-4000-8000-000000000003'
const queue = jest.mocked(enqueueConversationRender)

describe('POST /api/v1/characters/[id]?action=refresh-archive (L362)', () => {
  let findByCharacterId: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    findByCharacterId = jest.fn(async () => [{ id: 'chat-1' }, { id: 'chat-2' }])
    // A merge into a waiting render does not throw.
    queue.mockResolvedValue({ jobId: 'job', isNew: false })
  })

  async function refresh() {
    const character = { id: CHAR_ID, name: 'Odalys Finch', archivedAt: null }
    const res = await handlePost(
      new Request(`http://localhost/api/v1/characters/${CHAR_ID}?action=refresh-archive`, { method: 'POST' }),
      {
        user: { id: 'user-1' },
        repos: {
          characters: { findByIdRaw: jest.fn(async () => character), findById: jest.fn(async () => character) },
          chats: { findByCharacterId },
        },
      } as never,
      CHAR_ID,
    )
    return { status: res.status, body: await res.json() }
  }

  it('goes on past a chat that could not be queued, logs it and counts it', async () => {
    queue.mockRejectedValueOnce(new Error('database is locked'))

    expect(await refresh()).toEqual({ status: 200, body: { queued: 1, failed: 1, total: 2 } })

    expect(queue).toHaveBeenCalledTimes(2)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
      characterId: CHAR_ID, chatId: 'chat-1', error: 'database is locked',
    })
  })

  it('answers an error when none could be queued', async () => {
    queue.mockRejectedValue(new Error('database is locked'))

    const { status, body } = await refresh()

    expect(status).toBe(500)
    expect(body.error).toContain('None of the 2 conversations')
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it('answers an error when the conversations could not be read', async () => {
    // The repository answers a failed read with an empty list, except in the strict scope.
    findByCharacterId.mockImplementation(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error')
      return []
    })

    expect((await refresh()).status).toBe(500)
    expect(queue).not.toHaveBeenCalled()
  })

  it('counts a conversation whose render is already waiting as queued, and none as nothing to do', async () => {
    expect(await refresh()).toEqual({ status: 200, body: { queued: 2, failed: 0, total: 2 } })
    findByCharacterId.mockResolvedValue([])
    expect(await refresh()).toEqual({ status: 200, body: { queued: 0, failed: 0, total: 0 } })
  })
})
