/**
 * What is whispered stays out of the running summary. The summary is posted to
 * the whole room and copied into every participant's vault, the character a
 * whisper was kept from included.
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
  removeConversationSummariesFromVaults: jest.fn(),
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

import {
  checkAndGenerateSummaryIfNeeded,
  generateContextSummary,
  partitionMessagesIntoTurns,
  rewriteContextSummary,
  turnsFolded,
  withoutLinesLeftOut,
} from '@/lib/chat/context-summary'
import { runFoldPass } from '@/lib/memory/extraction'
import { postLibrarianSummaryAnnouncement } from '@/lib/services/librarian-notifications/writer'
import { removeConversationSummariesFromVaults, writeConversationSummaryToVaults } from '@/lib/file-storage/conversation-summary-vault-bridge'
import { getRepositories } from '@/lib/repositories/factory'
import { foldChatSummary, generateTitleFromSummary } from '@/lib/memory/cheap-llm-tasks'

const mockRepos = getRepositories as jest.Mock
const mockFold = foldChatSummary as jest.Mock
const mockTitle = generateTitleFromSummary as jest.Mock

type AnyRecord = Record<string, unknown>

const CHARS: Record<string, string> = {
  'char-charlie': 'Charlie',
  'char-friday': 'Friday',
  'char-basil': 'Basil',
}

type Row = AnyRecord & { id: string }

function row(id: string, role: 'USER' | 'ASSISTANT', content: string, more: AnyRecord = {}): Row {
  return {
    type: 'message',
    id,
    role,
    content,
    participantId: role === 'USER' ? 'p-charlie' : 'p-friday',
    createdAt: '2026-09-21T10:00:00.000Z',
    ...more,
  }
}

const whisper = (id: string, role: 'USER' | 'ASSISTANT', to: string) =>
  row(id, role, `SECRET ${id}`, { targetParticipantIds: [to] })

/** `count` turns: a line of the user's persona and Friday's answer. */
function turns(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => [
    row(`u${i + 1}`, 'USER', `user line ${i + 1}`),
    row(`a${i + 1}`, 'ASSISTANT', `assistant line ${i + 1}`),
  ]).flat()
}

function primeRepos(messages: Row[], over: AnyRecord = {}) {
  const participants = [
    { id: 'p-charlie', type: 'CHARACTER', status: 'active', characterId: 'char-charlie' },
    { id: 'p-friday', type: 'CHARACTER', status: 'active', characterId: 'char-friday' },
    { id: 'p-basil', type: 'CHARACTER', status: 'active', characterId: 'char-basil' },
  ]

  const chat = {
    id: 'chat-1',
    title: 'Tuesday-Night Pie',
    chatType: 'roleplay',
    participants,
    contextSummary: null,
    lastSummaryTurn: 0,
    compactionGeneration: 0,
    timelineMode: 'realtime',
    projectId: null,
    ...over,
  }
  const update = jest.fn(async () => undefined)

  mockRepos.mockReturnValue({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: jest.fn(async () => chat),
      getMessages: jest.fn(async () => messages),
      update,
      addMessage: jest.fn(async () => undefined),
      deleteMessagesByIds: jest.fn(async () => 0),
    },
    characters: {
      findByIdRaw: jest.fn(async (id: string) => (CHARS[id] ? { id, name: CHARS[id] } : null)),
    },
  })
  return { update, chats: mockRepos().chats as Record<string, jest.Mock> }
}

function options(): never {
  return {
    userId: 'user-1',
    chatId: 'chat-1',
    connectionProfile: { id: 'profile-1', maxContext: 8000 },
    availableProfiles: [{ id: 'profile-1' }],
  } as never
}

/** The `newTurns` array the fold was handed. */
function foldedTurns() {
  return (mockFold.mock.calls[0][0] as { newTurns: Array<{ speaker: string; content: string }> })
    .newTurns
}

beforeEach(() => {
  jest.clearAllMocks()
  // The summary repeats every line it was given, so a leak shows in it.
  mockFold.mockImplementation(async (input: { newTurns: Array<{ content: string }> }) => ({
    success: true,
    result: input.newTurns.map(t => t.content).join('\n'),
  }))
  mockTitle.mockResolvedValue({ success: false, error: 'not under test' })
})

it('keeps whispers out of the summary, the post to the room and every vault copy', async () => {
  const messages = turns(10)
  messages.splice(1, 0, whisper('w-in', 'ASSISTANT', 'p-charlie'))
  messages.splice(3, 0, whisper('w-turn', 'USER', 'p-friday'), whisper('w-answer', 'ASSISTANT', 'p-charlie'))
  const { update } = primeRepos(messages)

  expect((await generateContextSummary(options())).success).toBe(true)

  // Five whole turns of what the room heard, not fewer for the whispers.
  expect(foldedTurns().map(t => t.content)).toEqual(turns(5).map(m => m.content))
  const posted = (postLibrarianSummaryAnnouncement as jest.Mock).mock.calls[0][0]
  expect(posted.targetParticipantIds).toBeNull()
  expect(posted.summary).not.toContain('SECRET')
  const vault = (writeConversationSummaryToVaults as jest.Mock).mock.calls[0][0]
  expect(vault.participantCharacterIds).toContain('char-basil')
  expect(vault.summary).not.toContain('SECRET')
  // Not anchored, so a whisper stays in the history of the two it was between.
  const stored = (update.mock.calls as unknown[][])[0][1] as { summaryAnchorMessageIds: string[]; lastSummaryTurn: number }
  expect(stored.summaryAnchorMessageIds).toEqual(turns(5).map(m => m.id))
  expect(stored.lastSummaryTurn).toBe(5)
})

it('posts the new summary although the old whisper could not be swept (S1.P12)', async () => {
  const old = row('s-old', 'ASSISTANT', '[Summary] Earlier.', { systemSender: 'librarian', participantId: null })
  const { chats } = primeRepos([...turns(10), old])
  chats.deleteMessagesByIds.mockRejectedValue(new Error('database is locked'))

  expect((await generateContextSummary(options())).success).toBe(true)

  expect(chats.deleteMessagesByIds).toHaveBeenCalledWith('chat-1', ['s-old'])
  expect(postLibrarianSummaryAnnouncement).toHaveBeenCalledTimes(1)
})

it('gives no vault copy to a character who joined without the history, and takes away an old one (#1024)', async () => {
  const at = (minute: number) => `2026-09-21T10:${String(minute).padStart(2, '0')}:00.000Z`
  const messages = turns(10).map((m, i) => ({ ...m, createdAt: at(i + 1) }))
  const seat = (id: string, characterId: string, joined: number, hasHistoryAccess: boolean) =>
    ({ id, type: 'CHARACTER', status: 'active', characterId, hasHistoryAccess, createdAt: at(joined) })
  primeRepos(messages, {
    // The anchors the fold replaces reach no further than the seat's arrival.
    summaryAnchorMessageIds: [],
    participants: [
      seat('p-charlie', 'char-charlie', 0, false),
      seat('p-friday', 'char-friday', 5, true),
      seat('p-basil', 'char-basil', 5, false),
    ],
  })

  expect((await generateContextSummary(options())).success).toBe(true)

  const vault = (writeConversationSummaryToVaults as jest.Mock).mock.calls[0][0]
  expect(vault.participantCharacterIds).toEqual(['char-charlie', 'char-friday'])
  expect(vault.castCharacterIds).toEqual(['char-charlie', 'char-friday', 'char-basil'])
  expect(removeConversationSummariesFromVaults).toHaveBeenCalledWith({ chatId: 'chat-1', participantCharacterIds: ['char-basil'] })
})

it('applies the same rule when the summary is rewritten in place', async () => {
  const messages = turns(3).map((m, i) => ({ ...m, createdAt: `2026-09-21T10:0${i + 1}:00.000Z` }))
  primeRepos(messages, {
    contextSummary: 'The silver goes on Friday.',
    summaryAnchorMessageIds: ['u1', 'a1'],
    participants: [
      { id: 'p-charlie', characterId: 'char-charlie', hasHistoryAccess: false, createdAt: '2026-09-21T10:00:00.000Z' },
      { id: 'p-basil', characterId: 'char-basil', hasHistoryAccess: false, createdAt: '2026-09-21T10:04:00.000Z' },
    ],
  })
  expect(await rewriteContextSummary('chat-1', s => s.replace('silver', 'brass'))).toBe(true)
  expect((writeConversationSummaryToVaults as jest.Mock).mock.calls[0][0].participantCharacterIds).toEqual(['char-charlie'])
  expect(removeConversationSummariesFromVaults).toHaveBeenCalledWith({ chatId: 'chat-1', participantCharacterIds: ['char-basil'] })
})

it('still hands the whispers to the memory passes, which sort them by character', async () => {
  const messages = turns(11)
  messages.splice(10, 0, whisper('w-between', 'ASSISTANT', 'p-charlie'))
  primeRepos(messages, {
    contextSummary: 'Earlier.',
    lastSummaryTurn: 5,
    summaryAnchorMessageIds: turns(5).map(m => m.id),
  })

  expect((await generateContextSummary(options())).success).toBe(true)

  const window = (runFoldPass as jest.Mock).mock.calls[0][2].windowMessages as Row[]
  expect(window[0].id).toBe('w-between')
  expect(window.at(-1)?.id).toBe('a6')
})

describe('the gate', () => {
  const check = (messages: Row[], over: AnyRecord = {}) => {
    primeRepos(messages, { lastRenameCheckInterchange: 100, ...over })
    return checkAndGenerateSummaryIfNeeded(
      'chat-1', 'ANTHROPIC' as never, 'm', 'user-1', { id: 'profile-1' } as never, [], { awaitFold: true },
    )
  }

  it('does not count whispers as turns to fold', async () => {
    const whispered = Array.from({ length: 6 }, (_, i) => [
      whisper(`wu${i}`, 'USER', 'p-friday'),
      whisper(`wa${i}`, 'ASSISTANT', 'p-charlie'),
    ]).flat()
    await check([...turns(6), ...whispered])
    expect(mockFold).not.toHaveBeenCalled()
  })

  it('goes by what the summary covers when an old count took whispers for turns', async () => {
    await check(turns(16), {
      contextSummary: 'Earlier.',
      lastSummaryTurn: 10,
      summaryAnchorMessageIds: [...turns(5).map(m => m.id), 'wu0', 'wa0'],
    })
    expect(foldedTurns()[0].content).toBe('user line 6')
  })
})

/**
 * #978: a summary made when whispers were turns too. Its count and its anchors
 * were taken over turns that are divided differently now.
 */
describe('a summary folded while whispers were still turns', () => {
  const covered = (messages: Row[], chat: { lastSummaryTurn: number; summaryAnchorMessageIds: string[] }) =>
    turnsFolded(partitionMessagesIntoTurns(withoutLinesLeftOut(messages as never)), chat)

  it('folds a public line that followed a whispered opener just past the old boundary', async () => {
    // Turn 6 was opened by a whisper and answered aloud; turns 1-5 were folded.
    const messages = turns(11)
    messages.splice(10, 0, whisper('w-turn', 'USER', 'p-friday'), row('a-aloud', 'ASSISTANT', 'said aloud'))
    const old = { lastSummaryTurn: 5, summaryAnchorMessageIds: turns(5).map(m => m.id) }
    expect(covered(messages, old)).toBe(4)

    const { update } = primeRepos(messages, { contextSummary: 'Earlier.', ...old })
    expect((await generateContextSummary(options())).success).toBe(true)

    expect(foldedTurns().map(t => t.content)).toEqual([
      'user line 5', 'assistant line 5', 'said aloud', 'user line 6', 'assistant line 6',
    ])
    const stored = (update.mock.calls as unknown[][])[0][1] as { summaryAnchorMessageIds: string[]; lastSummaryTurn: number }
    expect(stored.summaryAnchorMessageIds).toContain('a-aloud')
    // Read to its end now, so the next fold goes on from there.
    expect(covered(messages, stored)).toBe(6)
  })

  it('starts at the first public turn when everything folded was a whisper', async () => {
    const whispered = Array.from({ length: 5 }, (_, i) => [
      whisper(`wu${i}`, 'USER', 'p-friday'),
      whisper(`wa${i}`, 'ASSISTANT', 'p-charlie'),
    ]).flat()
    const messages = [...whispered, ...turns(11)]
    const old = { lastSummaryTurn: 5, summaryAnchorMessageIds: whispered.map(m => m.id) }
    expect(covered(messages, old)).toBe(0)

    primeRepos(messages, { contextSummary: 'Earlier.', ...old })
    expect((await generateContextSummary(options())).success).toBe(true)
    expect(foldedTurns()[0].content).toBe('user line 1')
  })

  it('is not sent back over the chat by one line without an anchor further back', () => {
    // A covered reply regenerated in a version that kept the summary.
    const anchors = turns(10).map(m => m.id).filter(id => id !== 'a2')
    expect(covered(turns(16), { lastSummaryTurn: 10, summaryAnchorMessageIds: anchors })).toBe(10)
  })
})
