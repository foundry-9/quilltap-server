/**
 * The context-summary fold's title (bugs 163 and 164).
 *
 * The fold writes a fresh title after every pass. It used to write it straight
 * to the column: over a title the user had set by hand (164), and without
 * telling the Lantern the scene had moved, so a chat retitled three times got
 * one story background (163). Both rules now live in `applyAutoTitle`; this
 * pins that the fold goes through it and does not pay for a title it may not
 * use.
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

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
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

import { generateContextSummary, checkAndGenerateSummaryIfNeeded, isContextSummaryFoldInFlight } from '@/lib/chat/context-summary'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { foldChatSummary, generateTitleFromSummary } from '@/lib/memory/cheap-llm-tasks'
import { applyAutoTitle } from '@/lib/chat/auto-title'

const mockRepos = getRepositories as jest.Mock
const mockFold = foldChatSummary as jest.Mock
const mockTitle = generateTitleFromSummary as jest.Mock
const mockApply = applyAutoTitle as jest.Mock

const chatSettings = {
  storyBackgroundsSettings: { enabled: true },
  cheapLLMSettings: { strategy: 'auto', fallbackToLocal: false },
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
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: jest.fn(async () => chat),
      getMessages: jest.fn(async () => messages),
      update: jest.fn(async () => undefined),
      addMessage: jest.fn(async () => undefined),
      deleteMessagesByIds: jest.fn(async () => 0),
    },
    characters: { findByIdRaw: jest.fn(async () => ({ id: 'char-amy', name: 'Amy' })) },
  })
  jest.mocked(getInstanceSettings).mockResolvedValue(chatSettings as never)
}

function options(): never {
  return {
    userId: 'user-1',
    chatId: 'chat-1',
    connectionProfile: { id: 'profile-1', maxContext: 8000 },
    availableProfiles: [{ id: 'profile-1' }],
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
  mockFold.mockResolvedValue({
    success: true,
    result: 'Active threads: bread and cheese.',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  })
  mockTitle.mockResolvedValue({ success: true, result: 'Bread, Cheese, and Borrowed Stars' })
})

describe('generateContextSummary — fold title', () => {
  it('routes the fold title through applyAutoTitle with chat settings (bug 163)', async () => {
    primeRepos()
    const result = await generateContextSummary(options())

    expect(result.success).toBe(true)
    expect(mockApply).toHaveBeenCalledTimes(1)
    expect(mockApply).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      chatId: 'chat-1',
      title: 'Bread, Cheese, and Borrowed Stars',
      chatSettings,
      source: 'summary-fold',
    }))
  })

  it('never writes the title column itself', async () => {
    primeRepos()
    await generateContextSummary(options())

    const repos = mockRepos.mock.results[0].value
    const titleWrites = (repos.chats.update as jest.Mock).mock.calls
      .filter(([, patch]) => patch && 'title' in patch)
    expect(titleWrites).toEqual([])
  })

  it('skips the title call entirely on a hand-renamed chat (bug 164)', async () => {
    primeRepos({ isManuallyRenamed: true, title: 'My Own Title' })
    const result = await generateContextSummary(options())

    expect(result.success).toBe(true)
    expect(mockFold).toHaveBeenCalledTimes(1)
    expect(mockTitle).not.toHaveBeenCalled()
    expect(mockApply).not.toHaveBeenCalled()
  })
})

describe('generateContextSummary — no summary row in the transcript (4.17 data-model leftovers, Phase 4)', () => {
  it('stores the fold on the chat and adds no message row', async () => {
    primeRepos()
    const result = await generateContextSummary(options())

    expect(result.success).toBe(true)
    const repos = mockRepos.mock.results[0].value
    expect(repos.chats.update).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      contextSummary: 'Active threads: bread and cheese.',
    }))
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
  })
})

describe('generateContextSummary — one transcript read feeds both fold passes (finding 13)', () => {
  it('hands both passes the transcript the fold already read', async () => {
    const { buildExtractionContext, runFoldPass } = jest.requireMock('@/lib/memory/extraction') as {
      buildExtractionContext: jest.Mock
      runFoldPass: jest.Mock
    }
    primeRepos()
    await generateContextSummary(options())

    const repos = mockRepos.mock.results[0].value
    // One read for the fold, one fresh read for the whisper sweep; the passes read none.
    expect((repos.chats.getMessages as jest.Mock).mock.calls).toHaveLength(2)
    // One extraction context, built on that transcript, serves both passes.
    expect(buildExtractionContext).toHaveBeenCalledTimes(1)
    const transcript = buildExtractionContext.mock.calls[0][2].messages
    expect(transcript).toHaveLength(24)
    // The chat goes in with the new summary's anchors: they decide which
    // holders are shown that summary (#1092).
    const anchored = (repos.chats.update as jest.Mock).mock.calls
      .map((c: unknown[]) => (c[1] as { summaryAnchorMessageIds?: string[] }).summaryAnchorMessageIds)
      .find(Boolean)
    expect(anchored!.length).toBeGreaterThan(0)
    expect(buildExtractionContext.mock.calls[0][2].chat.summaryAnchorMessageIds).toEqual(anchored)
    expect(runFoldPass.mock.calls.map((c: unknown[]) => c[1])).toEqual(['episode-fold', 'other-fold'])
    const ctx = buildExtractionContext.mock.results[0].value
    for (const call of runFoldPass.mock.calls) expect(call[0]).toBe(await ctx)
  })
})

describe('generateContextSummary — one fold per chat at a time', () => {
  it('a second call made mid-fold joins the running fold: one fold, one title', async () => {
    primeRepos()
    let release!: () => void
    mockFold.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({
        success: true,
        result: 'Active threads: a truck called Nobody.',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })
    }))

    const first = generateContextSummary(options())
    // Let the first fold reach its LLM call before the second reply arrives.
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve()
    expect(isContextSummaryFoldInFlight('chat-1')).toBe(true)
    const second = generateContextSummary(options())

    release()
    const [a, b] = await Promise.all([first, second])

    expect(a).toBe(b)
    expect(mockFold).toHaveBeenCalledTimes(1)
    expect(mockApply).toHaveBeenCalledTimes(1)
    expect(isContextSummaryFoldInFlight('chat-1')).toBe(false)
  })

  it('the post-reply gate stands aside while a fold is running', async () => {
    primeRepos()
    let release!: () => void
    mockFold.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({
        success: true,
        result: 'Active threads.',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })
    }))
    const running = generateContextSummary(options())
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve()

    const o = options() as unknown as Record<string, unknown>
    await checkAndGenerateSummaryIfNeeded(
      'chat-1', 'anthropic' as never, 'model', 'user-1',
      o.connectionProfile as never, o.availableProfiles as never,
      { awaitFold: true },
    )

    release()
    await running
    expect(mockFold).toHaveBeenCalledTimes(1)
  })

  it('a later call after the fold lands starts a fresh fold', async () => {
    primeRepos()
    await generateContextSummary(options())
    await generateContextSummary(options())
    expect(mockFold).toHaveBeenCalledTimes(2)
  })
})
