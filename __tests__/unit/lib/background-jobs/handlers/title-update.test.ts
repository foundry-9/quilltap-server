import { logger } from '@/lib/logger'
import { getRepositories as getDatabaseRepositories } from '@/lib/database/repositories'
import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy'
import { handleTitleUpdate } from '@/lib/background-jobs/handlers/title-update'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import {
  considerTitleUpdate,
  considerHelpChatTitleUpdate,
  extractRoomConversation,
} from '@/lib/memory/cheap-llm-tasks'
import { getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import { createTitleGenerationEvent } from '@/lib/services/system-events.service'
import { estimateMessageCost } from '@/lib/services/cost-estimation.service'

jest.mock('@/lib/logger', () => {
  const logger = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(),
  }
  logger.child.mockReturnValue(logger)
  return { logger }
})

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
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
jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(),
  resolveUncensoredCheapLLMSelection: jest.fn(),
}))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(() => ({ onDuty: false, routeDirect: false, failoverAllowed: false, source: 'off-duty' })),
}))
jest.mock('@/lib/concierge/chat-override', () => ({
  shouldUseUncensoredRoute: () => false,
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

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockConsiderTitleUpdate = considerTitleUpdate as jest.MockedFunction<typeof considerTitleUpdate>
const mockGetCheapLLMProvider = getCheapLLMProvider as jest.MockedFunction<typeof getCheapLLMProvider>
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

const createMockRepos = (chatOverrides: Record<string, unknown> = {}) => ({
  disguiseTimeline: { findByChatId: async () => [] },
  chats: {
    findById: jest.fn(async () => baseChat(chatOverrides)),
    getMessages: jest.fn(async () => []),
    update: jest.fn(async (..._args: unknown[]) => undefined),
  },
  connections: {
    findById: jest.fn(async () => ({
      id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-4o-mini',
    })),
    findAll: jest.fn(async () => []),
  },
})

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
  jest.mocked(getInstanceSettings).mockResolvedValue({
    cheapLLMSettings: {
      strategy: 'PROVIDER_CHEAPEST',
      userDefinedProfileId: null,
      defaultCheapProfileId: null,
      fallbackToLocal: true,
    },
  } as never)
  mockGetCheapLLMProvider.mockReturnValue({
    provider: 'OPENAI', modelName: 'gpt-4o-mini', connectionProfileId: 'profile-1', isLocal: false,
  } as never)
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
    const repos = createMockRepos()
    mockGetRepositories.mockReturnValue(repos as never)
    mockConsiderTitleUpdate.mockResolvedValue({
      success: false,
      error: '429 You exceeded your current quota',
    } as never)

    await handleTitleUpdate(baseJob({ currentInterchange: 2 }) as never)

    const cursorUpdates = repos.chats.update.mock.calls.filter(
      ([, patch]) => (patch as { lastRenameCheckInterchange?: number }).lastRenameCheckInterchange === 2,
    )
    expect(cursorUpdates).toHaveLength(1)
    // And NO title rename should have been applied.
    const titleUpdates = repos.chats.update.mock.calls.filter(
      ([, patch]) => 'title' in (patch as Record<string, unknown>),
    )
    expect(titleUpdates).toHaveLength(0)
  })

  it('does not burn the checkpoint when the check never ran', async () => {
    // Bug 107: burning the cursor is right for a quota error — it will still be
    // exhausted at the next checkpoint — and wrong for a timeout, which would
    // skip the rename entirely rather than defer it. Failing the job instead
    // leaves the cursor where it was for the retry.
    const repos = createMockRepos()
    mockGetRepositories.mockReturnValue(repos as never)
    mockConsiderTitleUpdate.mockResolvedValue({
      success: false,
      error: 'Request timed out.',
      timedOut: true,
    } as never)

    await expect(handleTitleUpdate(baseJob({ currentInterchange: 2 }) as never))
      .rejects.toThrow(/title-update/)

    const cursorUpdates = repos.chats.update.mock.calls.filter(
      ([, patch]) => (patch as { lastRenameCheckInterchange?: number }).lastRenameCheckInterchange === 2,
    )
    expect(cursorUpdates).toHaveLength(0)
  })

  it('advances lastRenameCheckInterchange when no cheap LLM is configured', async () => {
    const repos = createMockRepos()
    mockGetRepositories.mockReturnValue(repos as never)
    mockGetCheapLLMProvider.mockReturnValue(null as never)

    await handleTitleUpdate(baseJob({ currentInterchange: 3 }) as never)

    const cursorUpdates = repos.chats.update.mock.calls.filter(
      ([, patch]) => (patch as { lastRenameCheckInterchange?: number }).lastRenameCheckInterchange === 3,
    )
    expect(cursorUpdates).toHaveLength(1)
    // The cheap-LLM call should never have been attempted.
    expect(mockConsiderTitleUpdate).not.toHaveBeenCalled()
  })

  it('still advances lastRenameCheckInterchange when LLM succeeds with no rename', async () => {
    const repos = createMockRepos()
    mockGetRepositories.mockReturnValue(repos as never)
    mockConsiderTitleUpdate.mockResolvedValue({
      success: true,
      result: { needsNewTitle: false, suggestedTitle: null, reason: 'title still fits' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    } as never)

    await handleTitleUpdate(baseJob({ currentInterchange: 5 }) as never)

    const cursorUpdates = repos.chats.update.mock.calls.filter(
      ([, patch]) => (patch as { lastRenameCheckInterchange?: number }).lastRenameCheckInterchange === 5,
    )
    expect(cursorUpdates).toHaveLength(1)
  })
})

describe('TITLE_UPDATE in the child write buffer', () => {
  it.each([false, true])('preserves the cost event without reading after writing (hand rename: %s)', async (manuallyRenamed) => {
    const repos = createMockRepos()
    const addMessage = jest.fn()
    repos.chats.findById
      .mockResolvedValueOnce(baseChat())
      .mockResolvedValueOnce(baseChat({
        isManuallyRenamed: manuallyRenamed,
        title: manuallyRenamed ? 'A hand-written title' : 'Untitled',
      }))
    jest.mocked(getDatabaseRepositories).mockReturnValue({
      ...repos, chats: { ...repos.chats, addMessage },
    } as never)
    __resetProxyCacheForTesting()
    mockGetRepositories.mockReturnValue(getChildRepositoriesProxy())
    const actual = jest.requireActual<typeof import('@/lib/services/system-events.service')>(
      '@/lib/services/system-events.service',
    )
    jest.mocked(createTitleGenerationEvent).mockImplementationOnce(actual.createTitleGenerationEvent)
    mockConsiderTitleUpdate.mockResolvedValue({
      success: true,
      result: { needsNewTitle: true, suggestedTitle: 'A fresh title', reason: 'New topic' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    } as never)

    const writes = await runWithJobScope('job-1', async () => {
      await handleTitleUpdate(baseJob() as never)
      return flushPendingWrites()
    }, 'TITLE_UPDATE')

    expect(repos.chats.findById).toHaveBeenCalledTimes(2)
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
