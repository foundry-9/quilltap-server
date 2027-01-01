import { logger } from '@/lib/logger'
import { handleTitleUpdate } from '@/lib/background-jobs/handlers/title-update'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import {
  considerTitleUpdate,
  extractRoomConversation,
} from '@/lib/memory/cheap-llm-tasks'
import { createTitleGenerationEvent } from '@/lib/services/system-events.service'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'

jest.mock('@/lib/logger', () => {
  const logger = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(),
  }
  logger.child.mockReturnValue(logger)
  return { logger }
})

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  considerTitleUpdate: jest.fn(),
  considerHelpChatTitleUpdate: jest.fn(),
  extractRoomConversation: jest.fn(),
  // The real predicate: the handler must only fail the job for a *timeout*,
  // and these suites' failures are ordinary ones (bug 107).
  throwIfLostToTimeout: jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution').throwIfLostToTimeout,
}))
jest.mock('@/lib/services/system-events.service', () => ({
  createTitleGenerationEvent: jest.fn(),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn(async () => ({ cost: 0.0001 })),
}))
jest.mock('@/lib/image-gen/profile-resolution', () => ({
  resolveImageProfileForChat: jest.fn(async () => null),
}))

const mockConsiderTitleUpdate = considerTitleUpdate as jest.MockedFunction<typeof considerTitleUpdate>
const mockExtractRoomConversation = extractRoomConversation as jest.MockedFunction<typeof extractRoomConversation>

const baseChat = (overrides: Record<string, unknown> = {}) => ({
  id: 'chat-1',
  chatType: 'salon',
  title: 'Chat with Alice',
  isManuallyRenamed: false,
  contextSummary: null,
  lastRenameCheckInterchange: 0,
  participants: [],
  ...overrides,
})

const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: `${id}-model`, parameters: {}, ...over })

/** The repositories, and what the handler wrote to the chat. */
const fakeRepos = (profiles: object[] = [profile('profile-0'), profile('profile-1')], chat: Record<string, unknown> = {}) => useFakeRepositories({
  disguiseTimeline: { findByChatId: async () => [] },
  chats: {
    findById: async () => baseChat(chat) as never,
    getMessages: async () => [],
    update: async () => baseChat(chat) as never,
  },
  connections: {
    findById: async (id) => (profiles.find((p) => (p as { id: string }).id === id) ?? null) as never,
    findAll: async () => profiles as never,
    findAllOrThrow: async () => profiles as never,
  },
})

/** The patches of the chat that set the checkpoint to `interchange`. */
const cursorUpdates = (repos: ReturnType<typeof fakeRepos>, interchange: number) =>
  repos.mocks.chats.update.mock.calls.filter(([, patch]) => patch.lastRenameCheckInterchange === interchange)

const baseJob = (payloadOverrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  type: 'TITLE_UPDATE' as const,
  status: 'PROCESSING' as const,
  payload: {
    chatId: 'chat-1',
    connectionProfileId: 'profile-1',
    currentInterchange: 2,
    ...payloadOverrides,
  },
  priority: 0,
  attempts: 0,
  maxAttempts: 3,
  lastError: null,
  scheduledAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  completedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  mockExtractRoomConversation.mockReturnValue([
    { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' },
  ] as never)
})

describe('handleTitleUpdate — cursor advancement on failure', () => {
  // Regression: a persistently-failing cheap LLM (e.g. exhausted OpenAI quota)
  // used to leave `lastRenameCheckInterchange` at 0 forever, which caused
  // `shouldCheckTitleAtInterchange` to keep crossing checkpoint 2 on every
  // following turn and re-fire a fresh TITLE_UPDATE job each time.

  it('advances lastRenameCheckInterchange even when the cheap-LLM call fails', async () => {
    const repos = fakeRepos()
    mockConsiderTitleUpdate.mockResolvedValue({
      success: false,
      error: '429 You exceeded your current quota',
    } as never)

    await handleTitleUpdate(baseJob({ currentInterchange: 2 }) as never)

    expect(cursorUpdates(repos, 2)).toHaveLength(1)
    // And NO title rename should have been applied.
    const titleUpdates = repos.mocks.chats.update.mock.calls.filter(
      ([, patch]) => 'title' in (patch as Record<string, unknown>),
    )
    expect(titleUpdates).toHaveLength(0)
  })

  it('does not burn the checkpoint when the check never ran', async () => {
    // Bug 107: burning the cursor is right for a quota error — it will still be
    // exhausted at the next checkpoint — and wrong for a timeout, which would
    // skip the rename entirely rather than defer it. Failing the job instead
    // leaves the cursor where it was for the retry.
    const repos = fakeRepos()
    mockConsiderTitleUpdate.mockResolvedValue({
      success: false,
      error: 'Request timed out.',
      timedOut: true,
    } as never)

    await expect(handleTitleUpdate(baseJob({ currentInterchange: 2 }) as never))
      .rejects.toThrow(/title-update/)

    expect(cursorUpdates(repos, 2)).toHaveLength(0)
  })

  it('advances lastRenameCheckInterchange when there is no connection profile', async () => {
    const repos = fakeRepos([])

    await handleTitleUpdate(baseJob({ currentInterchange: 3 }) as never)

    expect(cursorUpdates(repos, 3)).toHaveLength(1)
    // The cheap-LLM call should never have been attempted.
    expect(mockConsiderTitleUpdate).not.toHaveBeenCalled()
  })

  it('still advances lastRenameCheckInterchange when LLM succeeds with no rename', async () => {
    const repos = fakeRepos()
    mockConsiderTitleUpdate.mockResolvedValue({
      success: true,
      result: { needsNewTitle: false, suggestedTitle: null, reason: 'title still fits' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    } as never)

    await handleTitleUpdate(baseJob({ currentInterchange: 5 }) as never)

    expect(cursorUpdates(repos, 5)).toHaveLength(1)
  })
})

describe('the model that is asked for the title', () => {
  const PROFILES = [profile('profile-0'), profile('profile-1'), profile('profile-2'), profile('desk', { isDangerousCompatible: true })]
  const seat = { id: 'seat', type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId: 'profile-2' }
  const askedOf = () => mockConsiderTitleUpdate.mock.calls[0]?.[3].connectionProfileId

  beforeEach(() => {
    mockConsiderTitleUpdate.mockResolvedValue({ success: true, result: { needsNewTitle: false, suggestedTitle: null, reason: 'fits' } } as never)
  })

  it("is the job's own profile's, and the first live seat's once that is gone", async () => {
    fakeRepos(PROFILES, { participants: [seat] })
    await handleTitleUpdate(baseJob() as never)
    expect(askedOf()).toBe('profile-1')

    mockConsiderTitleUpdate.mockClear()
    await handleTitleUpdate(baseJob({ connectionProfileId: 'gone' }) as never)
    expect(askedOf()).toBe('profile-2')
  })

  it('is the uncensored desk for an Unmoderated chat', async () => {
    fakeRepos(PROFILES, { conciergeMode: 'unmoderated' })
    await handleTitleUpdate(baseJob() as never)
    expect(askedOf()).toBe('desk')
  })

  it('is nobody when the profiles cannot be read: the job fails, and the checkpoint is not passed', async () => {
    const repos = fakeRepos(PROFILES)
    repos.failReads('connections', 'findAllOrThrow')
    await expect(handleTitleUpdate(baseJob() as never)).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(repos.mocks.chats.update).not.toHaveBeenCalled()
  })
})

describe('TITLE_UPDATE in the child write buffer', () => {
  it.each([false, true])('preserves the cost event without reading after writing (hand rename: %s)', async (manuallyRenamed) => {
    const repos = fakeRepos()
    repos.mocks.chats.findById
      .mockResolvedValueOnce(baseChat() as never)
      .mockResolvedValueOnce(baseChat({
        isManuallyRenamed: manuallyRenamed,
        title: manuallyRenamed ? 'A hand-written title' : 'Untitled',
      }) as never)
    const actual = jest.requireActual<typeof import('@/lib/services/system-events.service')>(
      '@/lib/services/system-events.service',
    )
    jest.mocked(createTitleGenerationEvent).mockImplementationOnce(actual.createTitleGenerationEvent)
    mockConsiderTitleUpdate.mockResolvedValue({
      success: true,
      result: { needsNewTitle: true, suggestedTitle: 'A fresh title', reason: 'New topic' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    } as never)

    const { writes } = await repos.inJobChild(() => handleTitleUpdate(baseJob() as never))

    expect(repos.mocks.chats.findById).toHaveBeenCalledTimes(2)
    expect(writes.map(({ method }) => method).sort()).toEqual(['chats.addMessage', 'chats.update'])
    expect(writes.find(({ method }) => method === 'chats.addMessage')?.args[1]).toMatchObject({
      promptTokens: 10,
      completionTokens: 5,
      estimatedCostUSD: 0.0001,
    })
    const chatPatch = writes.find(({ method }) => method === 'chats.update')?.args[1]
    expect(chatPatch).toMatchObject({ lastRenameCheckInterchange: 2 })
    if (manuallyRenamed) {
      expect(chatPatch).not.toHaveProperty('title')
    } else {
      expect(chatPatch).toHaveProperty('title', 'A fresh title')
    }
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('Read after buffered write'),
      expect.objectContaining({ readMethod: 'chats.findById' }),
    )
  })
})
