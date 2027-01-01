/**
 * `runHistorySweep` (lib/history/sweep.ts), the daily history sweep, end to
 * end over mocked storage and a mocked drafting model: what it reads, what it
 * files, and where each chat's cursor ends up.
 *
 * - General's history is never swept; a store that cannot take a write fails
 *   the job before any cursor moves.
 * - A drafted run writes one entry, one `unreviewed` filing that names its
 *   sources, moves the cursor to the last line covered, marks the history
 *   swept and posts the Librarian's count-only line.
 * - Whispers never reach the drafter.
 * - A failed draft stops that chat for the run: no entry, no cursor move.
 * - An empty answer on a long slice is retried as two halves.
 * - A chat inside the quiet wait is left alone unless the operator asked to
 *   sweep now.
 */

import { runHistorySweep, HISTORY_SWEEP_MIN_SLICE_MESSAGES } from '@/lib/history/sweep'
import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript'
import { loadSpeakerNames, SpeakerNameBook } from '@/lib/chat/speaker-names'
import { postLibrarianHistoryFilingAnnouncement } from '@/lib/services/librarian-notifications/writer'
import { createEntryDocument, historyStoreRefusal, readHistoryDocument, resolveHistoryStore } from '@/lib/history/store'
import { planStandingProposal } from '@/lib/history/standing'
import { resolveHistoryRoute } from '@/lib/history/route'
import { RepositoryReadError } from '@/lib/database/repository-errors'
import { EMPTY_DRAFT_ANSWER } from '@/lib/history/draft'
import { createMockChat, createMockMessage } from '../fixtures/test-factories'
import type { History } from '@/lib/schemas/history.types'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({ executeCheapLLMTask: jest.fn() }))
jest.mock('@/lib/services/chat-message/turn-transcript', () => ({ loadChatMessageEvents: jest.fn() }))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  loadSpeakerNames: jest.fn(),
}))
jest.mock('@/lib/memory/time/clock', () => ({
  ...jest.requireActual('@/lib/memory/time/clock'),
  memoryClockFor: jest.fn(async (_chat: unknown, nowMs: number) => ({ timeZone: 'UTC', nowMs, timelineMode: 'realtime' })),
}))
jest.mock('@/lib/services/librarian-notifications/writer', () => ({ postLibrarianHistoryFilingAnnouncement: jest.fn() }))
jest.mock('@/lib/history/store', () => ({
  resolveHistoryStore: jest.fn(),
  historyStoreRefusal: jest.fn(),
  readHistoryDocument: jest.fn(),
  createEntryDocument: jest.fn(),
}))
jest.mock('@/lib/history/standing', () => ({
  ...jest.requireActual('@/lib/history/standing'),
  readStandingFacts: jest.fn(async () => ({ content: '', mtime: null })),
  planStandingProposal: jest.fn(),
}))
jest.mock('@/lib/history/route', () => ({ resolveHistoryRoute: jest.fn() }))

const NOW = Date.parse('2026-11-20T12:00:00.000Z')
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const HISTORY_ID = '22222222-2222-4222-8222-222222222222'
const MOUNT_ID = 'mp-history'

function makeHistory(overrides: Partial<History> = {}): History {
  return {
    id: HISTORY_ID,
    ownerKind: 'project',
    ownerId: PROJECT_ID,
    sweepEnabled: true,
    sourceProjectIds: [],
    sweepFrom: '2026-11-01T00:00:00.000Z',
    lastSweptAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

/** A chat in the project, quiet since `lastAt`. */
function makeChat(lastAt: string): ChatMetadata {
  return createMockChat({ projectId: PROJECT_ID, title: 'The Brass Observatory', lastMessageAt: lastAt })
}

/** `n` spoken lines a minute apart, alternating operator and character. */
function spokenLines(n: number, startIso = '2026-11-19T09:00:00.000Z'): MessageEvent[] {
  const start = Date.parse(startIso)
  return Array.from({ length: n }, (_, i) => createMockMessage({
    id: `m-${i + 1}`,
    role: i % 2 === 0 ? 'USER' : 'ASSISTANT',
    participantId: i % 2 === 0 ? 'p-operator' : 'p-wren',
    content: `Line ${i + 1} about the orrery.`,
    createdAt: new Date(start + i * 60_000).toISOString(),
  }))
}

function draftItem(lead: string, worldChange: string | null = null) {
  return { lead, text: `${lead}, in a few sentences.`, timePhrase: null, worldChange }
}

let repos: {
  histories: { findById: jest.Mock; markSwept: jest.Mock }
  historyFilings: { findByHistoryId: jest.Mock; create: jest.Mock; update: jest.Mock }
  historySweepCursors: { findByHistoryId: jest.Mock; setCursor: jest.Mock }
  chats: { findAll: jest.Mock }
}

function useRepos(history: History, chats: ChatMetadata[]) {
  repos = {
    histories: { findById: jest.fn(async () => history), markSwept: jest.fn() },
    historyFilings: { findByHistoryId: jest.fn(async () => []), create: jest.fn(), update: jest.fn() },
    historySweepCursors: { findByHistoryId: jest.fn(async () => new Map()), setCursor: jest.fn() },
    chats: { findAll: jest.fn(async () => chats) },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveHistoryStore).mockResolvedValue({ mountPointId: MOUNT_ID, ownerName: 'Observatory Project' })
  jest.mocked(historyStoreRefusal).mockResolvedValue(null)
  jest.mocked(readHistoryDocument).mockResolvedValue(null)
  jest.mocked(createEntryDocument).mockImplementation(async (_mp, day) => `Knowledge/History/${day}.md`)
  jest.mocked(planStandingProposal).mockResolvedValue(null)
  jest.mocked(resolveHistoryRoute).mockResolvedValue({
    selection: { provider: 'OPENAI', modelName: 'gpt-test' },
    uncensoredFallback: null,
    maxTokens: 4000,
    profile: { id: 'profile-1' },
  } as never)
  jest.mocked(loadSpeakerNames).mockImplementation(async () => {
    const own = new Map([['p-operator', 'Thaddeus'], ['p-wren', 'Wren']])
    return new SpeakerNameBook(own, own, new Map())
  })
})

describe('runHistorySweep', () => {
  it("never sweeps General's history", async () => {
    useRepos(makeHistory({ ownerKind: 'general', ownerId: null }), [])

    const result = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    expect(result.skippedReason).toBe('general-is-never-swept')
    expect(executeCheapLLMTask).not.toHaveBeenCalled()
    expect(repos.histories.markSwept).not.toHaveBeenCalled()
  })

  it('fails the job, moving no cursor, when the store cannot take a write', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    jest.mocked(historyStoreRefusal).mockResolvedValue('the store is read-only')

    await expect(runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })).rejects.toThrow(/read-only/)
    expect(repos.historySweepCursors.setCursor).not.toHaveBeenCalled()
    expect(repos.historyFilings.create).not.toHaveBeenCalled()
    expect(repos.histories.markSwept).not.toHaveBeenCalled()
  })

  it('files one entry, moves the cursor past what it read, and announces the count', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    const lines = spokenLines(4)
    jest.mocked(loadChatMessageEvents).mockResolvedValue(lines)
    jest.mocked(executeCheapLLMTask).mockResolvedValue({
      success: true,
      result: [draftItem('The orrery was repaired'), draftItem('Wren found the missing gear')],
    } as never)

    const result = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    expect(result).toMatchObject({ chatsRead: 1, slicesDrafted: 1, itemCount: 2, more: false })
    expect(result.entryPaths).toEqual(['Knowledge/History/2026-11-19.md'])

    expect(createEntryDocument).toHaveBeenCalledTimes(1)
    const [mp, day, content] = jest.mocked(createEntryDocument).mock.calls[0]
    expect(mp).toBe(MOUNT_ID)
    expect(day).toBe('2026-11-19') // the day the lines were spoken, not the day filed
    expect(content).toContain('The orrery was repaired')
    expect(content).toContain('Wren found the missing gear')

    expect(repos.historyFilings.create).toHaveBeenCalledTimes(1)
    const filing = repos.historyFilings.create.mock.calls[0][0]
    expect(filing).toMatchObject({
      historyId: HISTORY_ID,
      kind: 'entry',
      origin: 'sweep',
      status: 'unreviewed',
      path: 'Knowledge/History/2026-11-19.md',
      itemCount: 2,
      leads: ['The orrery was repaired', 'Wren found the missing gear'],
      sources: [{ chatId: chat.id, firstMessageId: 'm-1', lastMessageId: 'm-4', itemCount: 2 }],
    })
    expect(typeof filing.runId).toBe('string')

    expect(repos.historySweepCursors.setCursor).toHaveBeenCalledWith(HISTORY_ID, chat.id, 'm-4', lines[3].createdAt)
    expect(repos.histories.markSwept).toHaveBeenCalledWith(HISTORY_ID, new Date(NOW).toISOString())
    expect(postLibrarianHistoryFilingAnnouncement).toHaveBeenCalledWith({
      chatId: chat.id, historyName: 'Observatory Project', itemCount: 2,
    })
  })

  it('reads past the cursor only, and never shows the drafter a whisper', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    const lines = spokenLines(5)
    lines[3] = { ...lines[3], content: 'A secret about the lens.', targetParticipantIds: ['p-wren'] }
    repos.historySweepCursors.findByHistoryId.mockResolvedValue(new Map([[chat.id, {
      id: `${HISTORY_ID}:${chat.id}`, historyId: HISTORY_ID, chatId: chat.id,
      lastMessageId: 'm-2', lastMessageAt: lines[1].createdAt,
      createdAt: lines[1].createdAt, updatedAt: lines[1].createdAt,
    }]]))
    jest.mocked(loadChatMessageEvents).mockResolvedValue(lines)
    jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: true, result: [draftItem('The lens was polished')] } as never)

    await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    const sent = JSON.stringify(jest.mocked(executeCheapLLMTask).mock.calls[0][1])
    expect(sent).not.toContain('Line 1 about')
    expect(sent).not.toContain('Line 2 about')
    expect(sent).toContain('Line 3 about')
    expect(sent).toContain('Line 5 about')
    expect(sent).not.toContain('A secret about the lens')
    expect(repos.historySweepCursors.setCursor).toHaveBeenCalledWith(HISTORY_ID, chat.id, 'm-5', lines[4].createdAt)
  })

  it('leaves a chat whose speakers cannot be named for the next run, and files the others (S1.P8)', async () => {
    const [unnamed, other] = [makeChat('2026-11-19T10:00:00.000Z'), makeChat('2026-11-19T10:00:00.000Z')]
    useRepos(makeHistory(), [unnamed, other])
    jest.mocked(loadChatMessageEvents).mockResolvedValue(spokenLines(4))
    const named = jest.mocked(loadSpeakerNames).getMockImplementation()!
    jest.mocked(loadSpeakerNames).mockImplementation(async (chat, options) => {
      if (chat.id === unnamed.id) throw new RepositoryReadError('chat_disguise_timeline', 'Error finding rows', { cause: new Error('disk I/O error') })
      return named(chat, options)
    })
    jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: true, result: [draftItem('The orrery was repaired')] } as never)

    expect(await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })).toMatchObject({ itemCount: 1 })
    expect(JSON.stringify(repos.historySweepCursors.setCursor.mock.calls)).toContain(other.id)
    expect(JSON.stringify(repos.historySweepCursors.setCursor.mock.calls)).not.toContain(unnamed.id)
  })

  it('a failed draft stops the chat: no entry and no cursor move', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    jest.mocked(loadChatMessageEvents).mockResolvedValue(spokenLines(4))
    jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: false, error: 'The provider is down' } as never)

    const result = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    expect(result.itemCount).toBe(0)
    expect(result.entryPaths).toEqual([])
    expect(createEntryDocument).not.toHaveBeenCalled()
    expect(repos.historyFilings.create).not.toHaveBeenCalled()
    expect(repos.historySweepCursors.setCursor).not.toHaveBeenCalled()
    expect(postLibrarianHistoryFilingAnnouncement).not.toHaveBeenCalled()
  })

  it('drafts a long slice that got an empty answer again in two halves', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    const n = HISTORY_SWEEP_MIN_SLICE_MESSAGES * 2
    jest.mocked(loadChatMessageEvents).mockResolvedValue(spokenLines(n))
    jest.mocked(executeCheapLLMTask)
      .mockResolvedValueOnce({ success: false, error: EMPTY_DRAFT_ANSWER } as never)
      .mockResolvedValueOnce({ success: true, result: [draftItem('The first half')] } as never)
      .mockResolvedValueOnce({ success: true, result: [draftItem('The second half')] } as never)

    const result = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    expect(executeCheapLLMTask).toHaveBeenCalledTimes(3)
    const firstHalf = JSON.stringify(jest.mocked(executeCheapLLMTask).mock.calls[1][1])
    const secondHalf = JSON.stringify(jest.mocked(executeCheapLLMTask).mock.calls[2][1])
    expect(firstHalf).toContain('Line 1 about')
    expect(firstHalf).not.toContain(`Line ${n} about`)
    expect(secondHalf).toContain(`Line ${n} about`)
    expect(secondHalf).not.toContain('Line 1 about')
    expect(result).toMatchObject({ slicesDrafted: 2, itemCount: 2 })
    expect(repos.historySweepCursors.setCursor).toHaveBeenCalledWith(HISTORY_ID, chat.id, `m-${n}`, expect.any(String))
  })

  it('leaves a chat inside the quiet wait alone unless asked to sweep now', async () => {
    const chat = makeChat(new Date(NOW - 30 * 60_000).toISOString())
    useRepos(makeHistory(), [chat])
    jest.mocked(loadChatMessageEvents).mockResolvedValue(spokenLines(2, new Date(NOW - 40 * 60_000).toISOString()))
    jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: true, result: [draftItem('A late arrival')] } as never)

    const waited = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })
    expect(waited.chatsRead).toBe(0)
    expect(executeCheapLLMTask).not.toHaveBeenCalled()

    const now = await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW, ignoreWait: true })
    expect(now.chatsRead).toBe(1)
    expect(now.itemCount).toBe(1)
  })

  it('offers world changes as a standing-facts proposal', async () => {
    const chat = makeChat('2026-11-19T10:00:00.000Z')
    useRepos(makeHistory(), [chat])
    jest.mocked(loadChatMessageEvents).mockResolvedValue(spokenLines(2))
    jest.mocked(executeCheapLLMTask).mockResolvedValue({
      success: true, result: [draftItem('The observatory dome collapsed', 'The observatory has no dome.')],
    } as never)
    jest.mocked(planStandingProposal).mockResolvedValue({ kind: 'create', row: { kind: 'standing-proposal' } } as never)

    await runHistorySweep({ historyId: HISTORY_ID, nowMs: NOW })

    expect(planStandingProposal).toHaveBeenCalledWith(expect.objectContaining({
      newFacts: ['The observatory has no dome.'], origin: 'sweep', mountPointId: MOUNT_ID,
    }))
    expect(repos.historyFilings.create).toHaveBeenCalledWith({ kind: 'standing-proposal' })
  })
})
