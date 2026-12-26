/**
 * The regenerate job gives each summary to the characters that may read it and
 * takes an old copy from the others (#1024).
 */
import { beforeEach, expect, it, jest } from '@jest/globals'

const findAll = jest.fn<() => Promise<unknown[]>>()
const findById = jest.fn<(id: string) => Promise<unknown>>()
const getMessages = jest.fn<(id: string) => Promise<unknown[]>>()
const write = jest.fn<(input: unknown) => Promise<void>>()
const remove = jest.fn<(input: unknown) => Promise<void>>()
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => ({ chats: { findAll, findById, getMessages } }) }))
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: (input: unknown) => write(input),
  removeConversationSummariesFromVaults: (input: unknown) => remove(input),
  computeConversationStats: () => ({ messageCount: 1, firstMessageAt: null, lastMessageAt: null }),
}))

const { handleRegenerateConversationSummaries } = require('@/lib/background-jobs/handlers/regenerate-conversation-summaries') as typeof import('@/lib/background-jobs/handlers/regenerate-conversation-summaries')

const seat = (name: string, createdAt: string) =>
  ({ id: `p-${name}`, characterId: `c-${name}`, status: 'active', hasHistoryAccess: false, createdAt })
const chat = (id: string, participants: object[]) =>
  ({ id, title: id, contextSummary: 'They planned a theft.', summaryAnchorMessageIds: ['plan'], compactionGeneration: 2, participants })
const early = '2026-12-01T10:00:00.000Z'
const late = '2026-12-01T12:00:00.000Z'

beforeEach(() => {
  jest.clearAllMocks()
  getMessages.mockResolvedValue([{ type: 'message', id: 'plan', role: 'USER', content: 'x', createdAt: '2026-12-01T11:00:00.000Z' }])
  findById.mockImplementation(async (id) => (await findAll()).find((c) => (c as { id: string }).id === id) ?? null)
  write.mockResolvedValue(undefined)
  remove.mockResolvedValue(undefined)
})

it('writes for those with the history and removes the copy of the late joiner', async () => {
  findAll.mockResolvedValue([chat('group', [seat('odalys', early), seat('winifred', late)])])
  await handleRegenerateConversationSummaries({ id: 'job' } as never)
  expect(write).toHaveBeenCalledTimes(1)
  expect(write.mock.calls[0][0]).toMatchObject({ chatId: 'group', summaryGeneration: 2, participantCharacterIds: ['c-odalys'] })
  expect(remove).toHaveBeenCalledWith({ chatId: 'group', participantCharacterIds: ['c-winifred'] })
})

it('still writes when the old copy cannot be removed, and goes on to the next chat', async () => {
  remove.mockRejectedValue(new Error('vault'))
  findAll.mockResolvedValue([
    chat('group', [seat('odalys', early), seat('winifred', late)]),
    chat('imported', [seat('odalys', late), seat('bertram', late)]),
  ])
  await handleRegenerateConversationSummaries({ id: 'job' } as never)
  expect(write.mock.calls.map(c => (c[0] as { participantCharacterIds: string[] }).participantCharacterIds))
    .toEqual([['c-odalys'], ['c-odalys', 'c-bertram']])
})

it('copies the summary each chat has when its turn comes, not the one it had when the job began (#1102)', async () => {
  const seats = [seat('odalys', early)]
  findAll.mockResolvedValue([chat('withdrawn', seats), chat('refolded', seats), chat('deleted', seats)])
  findById.mockImplementation(async (id) => {
    if (id === 'withdrawn') return { ...chat(id, seats), contextSummary: null, compactionGeneration: 3 }
    if (id === 'refolded') return { ...chat(id, seats), contextSummary: 'They gave it up.', compactionGeneration: 3 }
    return null
  })

  await handleRegenerateConversationSummaries({ id: 'job' } as never)

  expect(write).toHaveBeenCalledTimes(1)
  expect(write.mock.calls[0][0]).toMatchObject({ chatId: 'refolded', summary: 'They gave it up.', summaryGeneration: 3 })
})
