/**
 * A fold whose chat changes while its model call runs (#1102).
 *
 * The fold read the row and the transcript once, waited for the model, and
 * then stored its summary, whatever had happened meanwhile: a summary that had
 * just been withdrawn came back, with its whisper and its vault copies. Here
 * the model call is held open, the chat is changed, and the call released. The
 * chat is an in-memory one; the job child is its real repository proxy, with
 * the host-RPC joined to the real dispatcher.
 */

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(async () => ({ cheapLLMSettings: { strategy: 'auto', fallbackToLocal: false } })),
}))
jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(() => ({ provider: 'OPENAI', modelName: 'cheap-model' })),
  resolveUncensoredCheapLLMSelection: jest.fn((s: unknown) => s),
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  foldChatSummary: jest.fn(),
  generateTitleFromSummary: jest.fn(async () => ({ success: true, result: 'A Title' })),
  generateHelpChatTitleFromSummary: jest.fn(),
  throwIfLostToTimeout: jest.fn(),
}))
jest.mock('@/lib/concierge/chat-override', () => ({ shouldUseUncensoredRoute: jest.fn(() => false) }))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(() => ({ routeDirect: false, source: 'off-duty', summaryClassification: false })),
}))
jest.mock('@/lib/services/system-events.service', () => ({
  createContextSummaryEvent: jest.fn(),
  createTitleGenerationEvent: jest.fn(),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn(async () => ({ cost: 0 })) }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueTitleUpdate: jest.fn(),
  enqueueChatDangerClassification: jest.fn(),
}))
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianSummaryAnnouncement: jest.fn(),
  SUMMARY_CONTENT_PREFIX: '[Summary]',
}))
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({
  writeConversationSummaryToVaults: jest.fn(),
  removeConversationSummariesFromVaults: jest.fn(),
  computeConversationStats: jest.fn(() => ({ messageCount: 0, firstMessageAt: null, lastMessageAt: null })),
}))
jest.mock('@/lib/services/commonplace-notifications/relevant-conversations-refresh', () => ({
  refreshRelevantConversationsOnFold: jest.fn(),
}))
jest.mock('@/lib/memory/extraction', () => ({
  buildExtractionContext: jest.fn(async () => ({})),
  runFoldPass: jest.fn(async () => ({})),
}))
jest.mock('@/lib/chat/auto-title', () => ({ applyAutoTitle: jest.fn(async () => 'applied') }))

import {
  generateContextSummary,
  generateContextSummaryAsync,
  invalidateContextSummaryIfMessageCovered,
  rewriteContextSummary,
  withdrawContextSummary,
} from '@/lib/chat/context-summary'
import { handleContextSummary } from '@/lib/background-jobs/handlers/context-summary'
import { handleRegenerateConversationSummaries } from '@/lib/background-jobs/handlers/regenerate-conversation-summaries'
import { logger } from '@/lib/logger'
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher'
import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy'
import { getRepositories as realRepositories } from '@/lib/database/repositories'
import { getRepositories } from '@/lib/repositories/factory'
import { foldChatSummary, generateTitleFromSummary } from '@/lib/memory/cheap-llm-tasks'
import { runFoldPass } from '@/lib/memory/extraction'
import { postLibrarianSummaryAnnouncement } from '@/lib/services/librarian-notifications/writer'
import { createContextSummaryEvent } from '@/lib/services/system-events.service'
import { refreshRelevantConversationsOnFold } from '@/lib/services/commonplace-notifications/relevant-conversations-refresh'
import {
  removeConversationSummariesFromVaults,
  writeConversationSummaryToVaults,
} from '@/lib/file-storage/conversation-summary-vault-bridge'

type Row = Record<string, any>

const CHAT = 'chat-1'
const PROFILE = { id: 'profile-1', provider: 'OPENAI', modelName: 'cheap-model', maxContext: 8000 }
const mockFold = foldChatSummary as unknown as jest.Mock

let chat: Row
let messages: Row[]
let vault: string | null
let repos: Row

/** Turns 1..count, two lines each: `u3` then `a3`. */
function lines(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => i + 1).flatMap((n) => [
    { type: 'message', id: `u${n}`, role: 'USER', content: `Question ${n}`, createdAt: '2026-05-01T10:00:00.000Z' },
    { type: 'message', id: `a${n}`, role: 'ASSISTANT', content: `Answer ${n}`, participantId: 'p-1', createdAt: '2026-05-01T10:00:01.000Z' },
  ])
}

const idsThrough = (turn: number) => lines(turn).map((m) => m.id)
const whispers = () => messages.filter((m) => m.systemSender === 'librarian').map((m) => m.content)

/** A chat of 20 turns whose summary covers the first five. */
function summarized() {
  Object.assign(chat, {
    contextSummary: 'OLD summary', compactionGeneration: 3, lastSummaryTurn: 5, summaryAnchorMessageIds: idsThrough(5),
  })
  messages.push({
    type: 'message', id: 'w-3', role: 'ASSISTANT', systemSender: 'librarian', content: 'OLD summary',
    summaryAnchor: { compactionGeneration: 3 }, createdAt: '2026-05-01T10:00:02.000Z',
  })
  vault = 'OLD summary'
}

const options = (over: Row = {}) => ({
  userId: 'user-1', chatId: CHAT, connectionProfile: PROFILE,
  cheapLLMSettings: { strategy: 'auto', fallbackToLocal: false }, availableProfiles: [PROFILE], ...over,
}) as never

/** Hold the next model call; `reached` settles once it is made. */
function holdModel(summary: string) {
  let release!: () => void
  let arrived!: () => void
  const reached = new Promise<void>((resolve) => { arrived = resolve })
  mockFold.mockImplementationOnce(() => {
    arrived()
    return new Promise((resolve) => {
      release = () => resolve({ success: true, result: summary, usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 } })
    })
  })
  return { reached, release: () => release() }
}

/** Nothing the dropped summary would have left behind. */
function expectNothingFollowed() {
  expect(postLibrarianSummaryAnnouncement).not.toHaveBeenCalled()
  expect(writeConversationSummaryToVaults).not.toHaveBeenCalled()
  expect(refreshRelevantConversationsOnFold).not.toHaveBeenCalled()
  expect(runFoldPass).not.toHaveBeenCalled()
  expect(generateTitleFromSummary).not.toHaveBeenCalled()
}

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(side: 'parent' | 'child') {
  if (side === 'child') process.env.QUILLTAP_JOB_CHILD = '1'
  else delete process.env.QUILLTAP_JOB_CHILD
  jest.mocked(getRepositories).mockReturnValue((side === 'child' ? getChildRepositoriesProxy() : repos) as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  __resetProxyCacheForTesting()
  chat = {
    id: CHAT, title: 'The Letters', chatType: 'salon', contextSummary: null, compactionGeneration: 0,
    lastSummaryTurn: 0, lastFullRebuildTurn: 0, summaryAnchorMessageIds: [], isManuallyRenamed: false,
    participants: [{ id: 'p-1', type: 'CHARACTER', status: 'active', characterId: 'char-marguerite', hasHistoryAccess: true }],
  }
  messages = lines(20)
  vault = null
  repos = {
    chats: {
      findAll: async () => [structuredClone(chat)],
      findById: async () => structuredClone(chat),
      getMessages: async () => structuredClone(messages),
      update: async (_id: string, patch: Row) => { Object.assign(chat, patch) },
      addMessage: async (_id: string, row: Row) => { messages.push(row) },
      deleteMessagesByIds: async (_id: string, ids: string[]) => {
        messages = messages.filter((m) => !ids.includes(m.id))
        return ids.length
      },
    },
    chatSceneCloses: { findByChatId: async () => [] },
    characters: { findByIdRaw: async () => ({ id: 'char-marguerite', name: 'Marguerite' }) },
    connections: { findById: async () => PROFILE, findAll: async () => [PROFILE] },
  }
  jest.mocked(realRepositories).mockReturnValue(repos as never)
  be('parent')
  jest.mocked(postLibrarianSummaryAnnouncement).mockImplementation(async (input) => {
    await getRepositories().chats.addMessage(input.chatId, {
      type: 'message', id: `w-${input.summaryAnchor!.compactionGeneration}`, role: 'ASSISTANT', systemSender: 'librarian',
      content: input.summary, summaryAnchor: input.summaryAnchor, createdAt: '2026-05-01T11:00:00.000Z',
    } as never)
    return null
  })
  jest.mocked(writeConversationSummaryToVaults).mockImplementation(async (input) => { vault = input.summary })
  jest.mocked(removeConversationSummariesFromVaults).mockImplementation(async () => { vault = null })
  mockFold.mockReset().mockResolvedValue({ success: true, result: 'NEW summary' })
  // The channel: the parent answers with its own repositories and environment.
  jest.mocked(callHost).mockImplementation(async (method, ...args) => {
    const before = jest.mocked(getRepositories).getMockImplementation()
    const wasChild = process.env.QUILLTAP_JOB_CHILD
    be('parent')
    try {
      const res = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method, args: structuredClone(args) })
      if (!res.ok) throw new Error(res.error?.message)
      return res.result as never
    } finally {
      if (wasChild) be('child')
      else if (before) jest.mocked(getRepositories).mockImplementation(before)
    }
  })
})

afterEach(() => be('parent'))

it('stores the summary, its whisper and its copies when nothing changed during the call', async () => {
  summarized()
  const model = holdModel('NEW summary')
  const fold = generateContextSummary(options())
  await model.reached
  // A line past the batch is not the fold's business.
  messages.find((m) => m.id === 'a20')!.content = 'Edited, and unread.'
  model.release()

  expect(await fold).toMatchObject({ success: true, wasGenerated: true, summary: 'NEW summary' })
  expect(chat).toMatchObject({
    contextSummary: 'NEW summary', compactionGeneration: 4, lastSummaryTurn: 10, summaryAnchorMessageIds: idsThrough(10),
  })
  expect(whispers()).toEqual(['NEW summary'])
  expect(vault).toBe('NEW summary')
  expect(runFoldPass).toHaveBeenCalledTimes(2)
  expect(generateTitleFromSummary).toHaveBeenCalledTimes(1)
})

it('drops the result when a covered message is changed during the call', async () => {
  summarized()
  const model = holdModel('OLD summary, extended')
  const fold = generateContextSummary(options())
  await model.reached
  messages = messages.filter((m) => m.id !== 'a2')
  expect(await invalidateContextSummaryIfMessageCovered(CHAT, ['a2'])).toBe(true)
  model.release()

  expect(await fold).toMatchObject({ success: false, wasGenerated: false, superseded: true })
  expect(chat).toMatchObject({ contextSummary: null, summaryAnchorMessageIds: [], lastSummaryTurn: 0, compactionGeneration: 4 })
  expect(whispers()).toEqual([])
  expect(vault).toBeNull()
  expectNothingFollowed()
  // The model call was made all the same.
  expect(createContextSummaryEvent).toHaveBeenCalledTimes(1)
})

describe.each([
  ['a summarized chat', summarized, 'OLD summary', 'a7'],
  ['a chat with no summary yet', () => {}, null, 'a3'],
])('a line only the running fold has read, in %s', (_label, setUp, kept, lineId) => {
  const changes: Array<[string, () => void]> = [
    ['edited', () => { messages.find((m) => m.id === lineId)!.content = 'The letters are elsewhere.' }],
    ['deleted', () => { messages = messages.filter((m) => m.id !== lineId) }],
    ['given to another speaker', () => { messages.find((m) => m.id === lineId)!.participantId = 'p-2' }],
    ['regenerated', () => {
      const line = messages.find((m) => m.id === lineId)!
      Object.assign(line, { swipeGroupId: 'g', swipeIndex: 0 })
      messages.push({ ...line, id: 'again', swipeIndex: 1, content: 'Another answer.' })
    }],
  ]

  it.each(changes)('is %s: the summary of the old text is not stored', async (_change, change) => {
    setUp()
    const before = { ...chat }
    const model = holdModel('Told from the old text')
    const fold = generateContextSummary(options())
    await model.reached
    change()
    await invalidateContextSummaryIfMessageCovered(CHAT, [lineId])
    model.release()

    expect(await fold).toMatchObject({ superseded: true })
    expect(chat).toEqual(before)
    expect(whispers()).toEqual(kept ? [kept] : [])
    expect(vault).toBe(kept)
    expectNothingFollowed()
  })
})

it('refuses a rebuild from scratch the same way', async () => {
  summarized()
  const model = holdModel('Rebuilt from the old text')
  const fold = generateContextSummary(options({ forceRegenerate: true }))
  await model.reached
  await withdrawContextSummary(chat as never, { resetFullRebuildTurn: false })
  model.release()

  expect(await fold).toMatchObject({ superseded: true })
  expect(chat.contextSummary).toBeNull()
})

it('refuses a fold that extended a summary whose words were replaced in place', async () => {
  summarized()
  const model = holdModel('OLD summary, extended')
  const fold = generateContextSummary(options())
  await model.reached
  await rewriteContextSummary(CHAT, (s) => s.replace('OLD', 'Corrected'))
  model.release()

  expect(await fold).toMatchObject({ superseded: true })
  expect(chat.contextSummary).toBe('Corrected summary')
  expect(vault).toBe('Corrected summary')
})

it('a change that lands while the fold is being stored withdraws what it stored', async () => {
  let edit: Promise<boolean> | undefined
  jest.mocked(writeConversationSummaryToVaults).mockImplementation(async (input) => {
    messages.find((m) => m.id === 'a3')!.content = 'Changed at the last moment.'
    edit = invalidateContextSummaryIfMessageCovered(CHAT, ['a3'])
    await new Promise((resolve) => setTimeout(resolve, 5))
    vault = input.summary
  })
  await generateContextSummary(options())

  expect(await edit).toBe(true)
  expect(chat.contextSummary).toBeNull()
  expect(whispers()).toEqual([])
  expect(vault).toBeNull()
})

it.each([
  ['superseded: no warning', true],
  ['failed: a warning', false],
])('the background update, %s', async (_label, superseded) => {
  summarized()
  const warn = jest.spyOn(logger, 'warn')
  const info = jest.spyOn(logger, 'info')
  let release!: (result: unknown) => void
  mockFold.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  generateContextSummaryAsync(options())
  await new Promise((resolve) => setTimeout(resolve, 5))
  if (superseded) await withdrawContextSummary(chat as never, { resetFullRebuildTurn: false })
  release(superseded ? { success: true, result: 'OLD summary, extended' } : { success: false, error: 'The provider said no' })
  await new Promise((resolve) => setTimeout(resolve, 20))

  const failures = warn.mock.calls.filter(([m]) => m.startsWith('[Context Summary] Failed for chat'))
  expect(failures).toHaveLength(superseded ? 0 : 1)
  const drops = info.mock.calls.filter(([m]) => m.startsWith('[Context Summary] Dropped a summary'))
  expect(drops).toHaveLength(superseded ? 1 : 0)
  warn.mockRestore()
  info.mockRestore()
})

describe('in the job child', () => {
  const job = { id: 'job-1', type: 'CONTEXT_SUMMARY', payload: { chatId: CHAT, connectionProfileId: 'profile-1' }, priority: 400 } as never

  /** Run `work` in the child and hand back what it left for the parent to apply. */
  async function inChild(work: () => Promise<unknown>) {
    be('child')
    try {
      return await runWithJobScope('job-1', async () => {
        await work()
        return flushPendingWrites()
      })
    } finally {
      be('parent')
    }
  }

  /** Change the chat as the parent, while the child's fold waits on its model. */
  async function inParent(work: () => Promise<unknown>) {
    be('parent')
    await work()
    be('child')
  }

  it('stores through the parent at once and buffers none of it', async () => {
    summarized()
    const writes = await inChild(() => generateContextSummary(options()))

    expect(callHost).toHaveBeenCalledWith('storeFoldedSummary', expect.objectContaining({ expectedGeneration: 3 }))
    expect(chat).toMatchObject({ contextSummary: 'NEW summary', compactionGeneration: 4 })
    expect(whispers()).toEqual(['NEW summary'])
    expect(vault).toBe('NEW summary')
    expect(writes).toEqual([])
  })

  it('the parent refuses a stale summary and its whisper, and nothing is left to apply', async () => {
    summarized()
    const model = holdModel('OLD summary, extended')
    const writes = await inChild(async () => {
      const fold = generateContextSummary(options())
      await model.reached
      await inParent(() => withdrawContextSummary(chat as never, { resetFullRebuildTurn: false }))
      model.release()
      expect(await fold).toMatchObject({ superseded: true })
    })

    expect(writes).toEqual([])
    expect(chat.contextSummary).toBeNull()
    expect(whispers()).toEqual([])
    expect(vault).toBeNull()
    expectNothingFollowed()
  })

  it.each(['before', 'after'])('Rebuild Summary: the stale fold finishes %s the queued job, and the new summary starts at turn 1', async (order) => {
    summarized()
    // The stale fold runs in the parent; the job in the child.
    const model = holdModel('OLD summary, extended')
    const stale = generateContextSummary(options())
    await model.reached
    await withdrawContextSummary(chat as never, { resetFullRebuildTurn: false })
    const finishStale = async () => {
      model.release()
      expect(await stale).toMatchObject({ superseded: true })
    }

    if (order === 'before') await finishStale()
    // In one process here the job would join the parent's flight; in the app the
    // child has flights of its own, so give it its own.
    const { createSingleFlight } = await import('@/lib/utils/single-flight')
    createSingleFlight('chat.contextSummary.folds').clear()
    await inChild(() => handleContextSummary(job))
    if (order === 'after') await finishStale()

    const input = mockFold.mock.calls[1][0]
    expect(input.priorSummary).toBeNull()
    expect(input.newTurns[0].content).toBe('Question 1')
    expect(chat).toMatchObject({ contextSummary: 'NEW summary', lastSummaryTurn: 5 })
    expect(whispers()).toEqual(['NEW summary'])
    expect(vault).toBe('NEW summary')
  })

  it('a job that joined a stale fold in its own process folds again when that is refused', async () => {
    summarized()
    const model = holdModel('OLD summary, extended')
    await inChild(async () => {
      const stale = generateContextSummary(options())
      await model.reached
      await inParent(() => withdrawContextSummary(chat as never, { resetFullRebuildTurn: false }))
      const rebuild = handleContextSummary(job)
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(mockFold).toHaveBeenCalledTimes(1)
      model.release()
      await Promise.all([stale, rebuild])
    })

    expect(mockFold).toHaveBeenCalledTimes(2)
    expect(mockFold.mock.calls[1][0].priorSummary).toBeNull()
    expect(chat).toMatchObject({ contextSummary: 'NEW summary', lastSummaryTurn: 5 })
  })
  it('a job that joined a fold whose model call failed makes its own', async () => {
    summarized()
    let fail!: () => void
    mockFold.mockImplementationOnce(() => new Promise((resolve) => {
      fail = () => resolve({ success: false, error: 'The provider said no' })
    }))
    await inChild(async () => {
      const stale = generateContextSummary(options())
      await new Promise((resolve) => setTimeout(resolve, 5))
      await inParent(() => withdrawContextSummary(chat as never, { resetFullRebuildTurn: false }))
      const rebuild = handleContextSummary(job)
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(mockFold).toHaveBeenCalledTimes(1)
      fail()
      await Promise.all([stale, rebuild])
    })

    expect(mockFold).toHaveBeenCalledTimes(2)
    expect(chat).toMatchObject({ contextSummary: 'NEW summary', lastSummaryTurn: 5 })
  })

  describe('the regenerate job', () => {
    const regenerate = () => inChild(() => handleRegenerateConversationSummaries({ id: 'job-1' } as never))

    it('asks the parent to copy the summary the chat has now', async () => {
      summarized()
      vault = null
      expect(await regenerate()).toEqual([])
      expect(callHost).toHaveBeenCalledWith('remirrorContextSummary', CHAT)
      expect(vault).toBe('OLD summary')
    })

    it('does not bring back a summary withdrawn after it listed the chats', async () => {
      summarized()
      repos.chats.findAll = async () => {
        const listed = [structuredClone(chat)]
        await inParent(() => withdrawContextSummary(chat as never, { resetFullRebuildTurn: false }))
        return listed
      }
      await regenerate()
      expect(chat.contextSummary).toBeNull()
      expect(vault).toBeNull()
      expect(writeConversationSummaryToVaults).not.toHaveBeenCalled()
    })

    it('a withdrawal that lands while the copies are written takes them away again', async () => {
      summarized()
      let withdrawn: Promise<number> | undefined
      jest.mocked(writeConversationSummaryToVaults).mockImplementation(async (input) => {
        withdrawn = withdrawContextSummary(chat as never, { resetFullRebuildTurn: false })
        await new Promise((resolve) => setTimeout(resolve, 5))
        vault = input.summary
      })
      await regenerate()
      await withdrawn
      expect(vault).toBeNull()
    })
  })
})
