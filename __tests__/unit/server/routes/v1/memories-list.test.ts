/**
 * What `GET /api/v1/memories` lists by (refactor 5.1, S13.P11). It takes a
 * character or a chat. It used to take a message too, and looked for that
 * message by reading the transcript of every chat in turn.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

// What the memories route brings with it and these cases never reach.
jest.mock('@/lib/memory/recall/search', () => ({}))
jest.mock('@/lib/memory/index-store/backfill', () => ({}))
jest.mock('@/lib/memory/admission', () => ({}))
jest.mock('@/lib/memory/retire', () => ({}))
jest.mock('@/lib/memory/repair', () => ({}))
jest.mock('@/lib/memory/maintenance', () => ({ MAINTENANCE_PHASES: ['fold-near-duplicates'] }))
jest.mock('@/lib/memory/anchor-gate-probe', () => ({}))
jest.mock('@/lib/embedding/embedding-job-scheduler', () => ({}))
jest.mock('@/lib/background-jobs/queue-service', () => ({}))
jest.mock('@/lib/background-jobs/regenerate-all-sweep', () => ({}))

import { listMemoriesQuery } from '@/lib/api/contract/schemas/memories'
import { getServerSession } from '@/lib/auth/session'
import { GET } from '@/server/routes/v1/memories/route'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const CHAT_ID = '11111111-1111-4111-8111-111111111111'
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222'
const REFUSAL = { error: 'Query parameter required: characterId or chatId' }

let repos: FakeRepositories

beforeEach(() => {
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' }, expires: '2099-01-01T00:00:00.000Z' } as never)
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    chats: {
      findAll: async () => [{ id: CHAT_ID }] as never,
      findById: async () => ({ id: CHAT_ID }) as never,
      getMessages: async () => [],
    },
    memories: { countByChatId: async () => 3 },
  })
})

const get = (query: string) => GET(new Request(`http://localhost:3000/api/v1/memories${query}`))

describe('GET /api/v1/memories', () => {
  it('refuses a messageId alone, and reads no transcript', async () => {
    const response = await get(`?messageId=${MESSAGE_ID}`)

    expect(repos.mocks.chats.findAll).not.toHaveBeenCalled()
    expect(repos.mocks.chats.getMessages).not.toHaveBeenCalled()
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual(REFUSAL)
  })

  it('refuses a request that names nothing to list by, with the same sentence', async () => {
    const response = await get('')

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual(REFUSAL)
  })

  it('does not describe messageId in its contract', () => {
    expect(Object.keys(listMemoriesQuery.shape)).toEqual(expect.arrayContaining(['characterId', 'chatId']))
    expect(Object.keys(listMemoriesQuery.shape)).not.toContain('messageId')
  })

  it('still counts the memories of a chat, and passes over a messageId beside it', async () => {
    const response = await get(`?chatId=${CHAT_ID}&messageId=${MESSAGE_ID}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ chatId: CHAT_ID, memoryCount: 3 })
    expect(repos.mocks.chats.getMessages).not.toHaveBeenCalled()
  })
})
