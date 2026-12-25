/**
 * The self-inventory "last turn" section reads the chat's newest LLM log row
 * and nothing more: one row, paged in SQL, rather than the chat's whole log
 * history decoded to look at its first element.
 */

import { buildLastTurnSection } from '@/lib/tools/handlers/self-inventory/builders'
import { getRepositories } from '@/lib/repositories/factory'
import type { Character } from '@/lib/schemas/types'

const findPage = jest.fn()
const findByChatId = jest.fn()
const findProfile = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue({
    llmLogs: { findPage, findByChatId },
    connections: { findById: findProfile },
    chats: { findById: jest.fn().mockResolvedValue(null) },
  } as unknown as ReturnType<typeof getRepositories>)
})

const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' }
const character = { id: 'char-1', name: 'Ada' } as unknown as Character

describe('buildLastTurnSection', () => {
  it('asks for the newest log row of the chat only', async () => {
    findPage.mockResolvedValue([{
      provider: 'openai',
      modelName: 'gpt-4o',
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      createdAt: '2026-11-30T00:00:00.000Z',
    }])

    const section = await buildLastTurnSection(character, context)

    expect(findPage).toHaveBeenCalledTimes(1)
    expect(findPage).toHaveBeenCalledWith({ kind: 'chat', chatId: 'chat-1' }, 1)
    expect(findByChatId).not.toHaveBeenCalled()
    expect(section).toEqual(expect.objectContaining({
      available: true,
      source: 'llm_log',
      provider: 'openai',
      modelName: 'gpt-4o',
      totalTokens: 120,
      loggedAt: '2026-11-30T00:00:00.000Z',
    }))
  })

  // #993: the turn was planned against the profile's window, not a table's.
  it('measures the turn against the window of the profile that ran it', async () => {
    findPage.mockResolvedValue([{
      provider: 'LLAMA_CPP',
      modelName: 'example-9b',
      connectionProfileId: 'profile-1',
      usage: { promptTokens: 32000, completionTokens: 768, totalTokens: 32768 },
      createdAt: '2026-11-30T00:00:00.000Z',
    }])
    findProfile.mockResolvedValue({ provider: 'LLAMA_CPP', modelName: 'example-9b', maxContext: 65536 })

    expect(await buildLastTurnSection(character, context)).toMatchObject({ contextWindow: 65536, utilizationPercent: 50 })
    expect(findProfile).toHaveBeenCalledWith('profile-1')

    // The profile has since been moved to another model.
    findProfile.mockResolvedValue({ provider: 'LLAMA_CPP', modelName: 'other-9b', maxContext: 65536 })
    expect((await buildLastTurnSection(character, context)).contextWindow).toBe(8192)
  })

  it('falls through to the chat when the chat has no log row', async () => {
    findPage.mockResolvedValue([])

    const section = await buildLastTurnSection(character, context)

    expect(section).toEqual(expect.objectContaining({ available: false, message: 'Chat not found.' }))
  })
})
