/**
 * What follows a context-summary fold — the episode pass, the fold-grain OTHER
 * pass and the title — is started together, through one gate capped by
 * `chatParallelCalls.maxParallelCalls`. An autonomous room waits on all of it
 * before its next turn, so this is time the room gets back. The episode
 * records still land before the OTHER pass admits anything.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(() => ({ provider: 'anthropic', modelName: 'claude-haiku-4-5-20251001' })),
  resolveUncensoredCheapLLMSelection: jest.fn((s: unknown) => s),
}))

jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  foldChatSummary: jest.fn(),
  generateTitleFromSummary: jest.fn(),
  generateHelpChatTitleFromSummary: jest.fn(),
}))

jest.mock('@/lib/concierge/chat-override', () => ({
  shouldUseUncensoredRoute: jest.fn(() => false),
}))

jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(() => ({ routeDirect: false, source: 'off-duty' })),
}))

jest.mock('@/lib/services/system-events.service', () => ({
  createContextSummaryEvent: jest.fn(),
  createTitleGenerationEvent: jest.fn(),
}))

jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn(async () => ({ cost: 0 })),
}))

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueTitleUpdate: jest.fn(),
}))

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianSummaryAnnouncement: jest.fn(),
  SUMMARY_CONTENT_PREFIX: '[Summary]',
}))

jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: jest.fn(),
  computeConversationStats: jest.fn(() => ({ messageCount: 0, firstMessageAt: null, lastMessageAt: null })),
}))

jest.mock('@/lib/services/commonplace-notifications/relevant-conversations-refresh', () => ({
  refreshRelevantConversationsOnFold: jest.fn(),
}))

jest.mock('@/lib/memory/extraction', () => ({
  buildExtractionContext: jest.fn(async (_chatId: string, _userId: string, opts: { messages?: unknown[] }) => ({
    messagesHandedIn: opts.messages,
  })),
  runFoldPass: jest.fn(async () => ({})),
}))

jest.mock('@/lib/chat/auto-title', () => ({
  applyAutoTitle: jest.fn(async () => 'applied'),
}))

jest.mock('@/lib/instance-settings', () => ({
  // The real reader, over this file's repository mock.
  getInstanceSettings: (...args: never[]) => jest.requireActual('@/lib/instance-settings').getInstanceSettings(...args),
  getChatParallelCallsSettings: jest.fn(),
}))

import { generateContextSummary } from '@/lib/chat/context-summary'
import { getRepositories } from '@/lib/repositories/factory'
import { foldChatSummary, generateTitleFromSummary } from '@/lib/memory/cheap-llm-tasks'
import { applyAutoTitle } from '@/lib/chat/auto-title'
import { buildExtractionContext, runFoldPass } from '@/lib/memory/extraction'
import { createContextSummaryEvent } from '@/lib/services/system-events.service'
import { getChatParallelCallsSettings } from '@/lib/instance-settings'
import { readError } from '@/__tests__/helpers/sqlite-fault'

const mockRepos = getRepositories as jest.Mock
const mockFold = foldChatSummary as jest.Mock
const mockTitle = generateTitleFromSummary as jest.Mock
const mockApply = applyAutoTitle as jest.Mock
const mockContext = buildExtractionContext as jest.Mock
const mockPass = runFoldPass as jest.Mock
const mockCostEvent = createContextSummaryEvent as jest.Mock
const mockSettings = getChatParallelCallsSettings as jest.Mock

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function primeRepos(chatOver: Record<string, unknown> = {}) {
  const chat = {
    id: 'chat-1',
    title: 'Flying Above the Clouds',
    chatType: 'salon',
    participants: [{ id: 'p-amy', type: 'CHARACTER', status: 'active', characterId: 'char-amy' }],
    contextSummary: null,
    lastSummaryTurn: 0,
    compactionGeneration: 0,
    timelineMode: 'realtime',
    projectId: null,
    isManuallyRenamed: false,
    ...chatOver,
  }
  const messages: Record<string, unknown>[] = []
  for (let i = 1; i <= 12; i++) {
    messages.push({ type: 'message', id: `u${i}`, role: 'USER', content: `u ${i}`, createdAt: '2026-09-23T04:00:00.000Z' })
    messages.push({ type: 'message', id: `a${i}`, role: 'ASSISTANT', content: `a ${i}`, participantId: 'p-amy', createdAt: '2026-09-23T04:00:01.000Z' })
  }
  mockRepos.mockReturnValue({
    chats: {
      findById: jest.fn(async () => chat),
      getMessages: jest.fn(async () => messages),
      update: jest.fn(async () => undefined),
      addMessage: jest.fn(async () => undefined),
      deleteMessagesByIds: jest.fn(async () => 0),
    },
    characters: { findByIdRaw: jest.fn(async () => ({ id: 'char-amy', name: 'Amy' })) },
  })
}

function options(): never {
  return {
    userId: 'user-1',
    chatId: 'chat-1',
    connectionProfile: { id: 'profile-1', maxContext: 8000 },
    cheapLLMSettings: { strategy: 'auto', fallbackToLocal: false },
    availableProfiles: [{ id: 'profile-1' }],
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
  mockSettings.mockResolvedValue({ maxParallelCalls: 4 })
  mockFold.mockResolvedValue({
    success: true,
    result: 'Active threads: bread and cheese.',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  })
  mockTitle.mockResolvedValue({ success: true, result: 'Bread, Cheese, and Borrowed Stars' })
  mockContext.mockImplementation(async (_chatId: string, _userId: string, opts: Record<string, unknown>) => ({ opts }))
  mockPass.mockResolvedValue({})
  primeRepos()
})

describe('the work after a summary fold runs together', () => {
  it('has both memory passes and the title call under way before any of them finishes', async () => {
    const episode = deferred<object>()
    const other = deferred<object>()
    const title = deferred<{ success: boolean; result: string }>()
    mockPass.mockImplementation((_ctx: unknown, pass: string) => (pass === 'episode-fold' ? episode.promise : other.promise))
    mockTitle.mockReturnValue(title.promise)

    let settled = false
    const fold = generateContextSummary(options()).then((r) => { settled = true; return r })
    await tick()
    await tick()

    expect(mockPass.mock.calls.map(c => c[1])).toEqual(['episode-fold', 'other-fold'])
    expect(mockTitle).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)

    // The fold waits for all three, in whatever order they finish.
    title.resolve({ success: true, result: 'A Title' })
    other.resolve({})
    await tick()
    expect(settled).toBe(false)
    episode.resolve({})
    await expect(fold).resolves.toMatchObject({ success: true, wasGenerated: true })
    expect(mockApply).toHaveBeenCalledWith(expect.objectContaining({ title: 'A Title', source: 'summary-fold' }))
  })

  it('tells the OTHER pass to admit nothing until the episode pass has finished', async () => {
    await generateContextSummary(options())
    const episodeRun = mockPass.mock.results[0].value
    expect(mockPass.mock.calls[0][2].admitAfter).toBeUndefined()
    expect(mockPass.mock.calls[1][2].admitAfter).toBe(episodeRun)
  })

  it('makes every call through one gate, as wide as the setting', async () => {
    mockSettings.mockResolvedValue({ maxParallelCalls: 2 })
    await generateContextSummary(options())
    expect(mockContext).toHaveBeenCalledTimes(1)
    const gate = mockContext.mock.calls[0][2].modelCalls
    expect(gate.limit).toBe(2)
    // Both passes run on the one context that holds that gate.
    expect(mockPass.mock.calls[0][0]).toBe(mockPass.mock.calls[1][0])
  })

  it('runs both passes when the setting cannot be read: the summary is written by then (S1.P14)', async () => {
    mockSettings.mockRejectedValue(readError('instance_settings'))
    await generateContextSummary(options())
    expect(mockPass).toHaveBeenCalledTimes(2)
    expect(mockContext.mock.calls[0][2].modelCalls.limit).toBe(4)
  })

  /** A pass (mocked whole here) that makes one model call through the context's gate. */
  function passMakingOneCall(onStart: () => void) {
    type Ctx = { opts: { modelCalls: { run: (work: () => Promise<void>) => Promise<void> } } }
    mockPass.mockImplementation(async (ctx: Ctx, pass: string) => {
      if (pass === 'episode-fold') await ctx.opts.modelCalls.run(async () => onStart())
      return {}
    })
  }

  it('with a setting of 1, makes the title call and a pass\'s model call one at a time', async () => {
    mockSettings.mockResolvedValue({ maxParallelCalls: 1 })
    const title = deferred<{ success: boolean; result: string }>()
    mockTitle.mockReturnValue(title.promise)
    let passCallStarted = false
    passMakingOneCall(() => { passCallStarted = true })

    const fold = generateContextSummary(options())
    await tick()
    await tick()
    expect(mockTitle).toHaveBeenCalledTimes(1)
    expect(passCallStarted).toBe(false)

    title.resolve({ success: true, result: 'A Title' })
    await fold
    expect(passCallStarted).toBe(true)
  })

  it('with a wider setting, makes a pass\'s model call while the title call is still out', async () => {
    const title = deferred<{ success: boolean; result: string }>()
    mockTitle.mockReturnValue(title.promise)
    let passCallStarted = false
    passMakingOneCall(() => { passCallStarted = true })

    const fold = generateContextSummary(options())
    await tick()
    await tick()
    expect(passCallStarted).toBe(true)

    title.resolve({ success: true, result: 'A Title' })
    await fold
  })

  it('writes the summary\'s cost event before the passes and the title start', async () => {
    await generateContextSummary(options())
    const costAt = mockCostEvent.mock.invocationCallOrder[0]
    expect(costAt).toBeLessThan(mockPass.mock.invocationCallOrder[0])
    expect(costAt).toBeLessThan(mockTitle.mock.invocationCallOrder[0])
  })

  it('still titles the chat, and still succeeds, when a memory pass fails', async () => {
    mockPass.mockImplementation(async (_ctx: unknown, pass: string) => {
      if (pass === 'episode-fold') throw new Error('pass blew up')
      return {}
    })
    const result = await generateContextSummary(options())
    expect(result.success).toBe(true)
    expect(mockApply).toHaveBeenCalledTimes(1)
  })

  it('still runs the memory passes when the title call fails', async () => {
    mockTitle.mockRejectedValue(new Error('title blew up'))
    const result = await generateContextSummary(options())
    expect(result.success).toBe(true)
    expect(mockPass).toHaveBeenCalledTimes(2)
    expect(mockApply).not.toHaveBeenCalled()
  })

  it('runs the passes and no title call on a hand-renamed chat', async () => {
    primeRepos({ isManuallyRenamed: true })
    await generateContextSummary(options())
    expect(mockPass).toHaveBeenCalledTimes(2)
    expect(mockTitle).not.toHaveBeenCalled()
  })
})
