/**
 * A character that joined, or came back, without "Include chat history in
 * context" forms no memory of what was said before then (#1103).
 *
 * Odalys and Bertram plan a theft; Winifred is added afterwards. The fold
 * passes and the turn transcript read each holder the chat from where its
 * history begins.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({ executeCheapLLMTask: jest.fn() }))
jest.mock('@/lib/memory/admission', () => require('../../../../helpers/admission-mock').admissionModuleMock())
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})

import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { runFoldPass } from '@/lib/memory/extraction'
import { historyCutOf } from '@/lib/memory/extraction/window'
import { buildTurnTranscript, transcriptVisibleTo } from '@/lib/services/chat-message/turn-transcript'
import type { Character, ChatParticipantBase, MessageEvent } from '@/lib/schemas/types'
import { admissionOutcome, mockAdmitRow } from '../../../../helpers/admission-mock'
import { makeExtractionContext, participantsFor, seatMessage, type TestContextOptions, type TestSeat } from '../../../../helpers/extraction-context'

const mockExecute = jest.mocked(executeCheapLLMTask)
type AnyRecord = Record<string, unknown>

const ODALYS: TestSeat = { characterId: 'c-odalys', name: 'Odalys', participantId: 's-odalys' }
const BERTRAM: TestSeat = { characterId: 'c-bertram', name: 'Bertram', participantId: 's-bertram' }
const WINIFRED: TestSeat = { characterId: 'c-winifred', name: 'Winifred', participantId: 's-winifred' }

const t = (minute: number) => `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`
const said = (id: string, minute: number, seat: TestSeat, over: Partial<MessageEvent> = {}) =>
  seatMessage(id, seat, `say-${id}`, t(minute), over)
const host = (id: string, minute: number, seat: TestSeat, toStatus: string) =>
  seatMessage(id, seat, id, t(minute), {
    participantId: null, systemSender: 'host', hostEvent: { participantId: seat.participantId, toStatus },
  } as unknown as Partial<MessageEvent>)

/** The three seats, Odalys and Bertram there from the start. */
function seats(winifred: Partial<ChatParticipantBase>, all: Partial<ChatParticipantBase> = {}): ChatParticipantBase[] {
  return participantsFor([ODALYS, BERTRAM, WINIFRED]).map(p => ({
    ...p,
    hasHistoryAccess: false,
    createdAt: t(0),
    ...all,
    ...(p.id === 's-winifred' ? winifred : {}),
  }))
}

function ctxFor(messages: MessageEvent[], participants: ChatParticipantBase[], over: Partial<TestContextOptions> = {}) {
  return makeExtractionContext({
    seats: [ODALYS, BERTRAM, WINIFRED],
    messages,
    chat: { participants },
    mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 },
    ...over,
  })
}

/** Each call: who it is for, and which lines its prompt shows. */
const reads = () => mockExecute.mock.calls.map(c =>
  [...(c[1] as Array<{ content: string }>).map(m => m.content).join('\n').matchAll(/say-(\w+)/g)].map(m => m[1]))
const rows = () => mockAdmitRow.mock.calls.map(c => c[0] as AnyRecord)
const rowsOf = (seat: TestSeat) => rows().filter(r => r.characterId === seat.characterId)

/** The lines each OTHER observer was shown, by observer. */
const observed = () => Object.fromEntries(mockExecute.mock.calls.map((c, i) => [c[9], reads()[i]]))

const answer = (raw: unknown) =>
  mockExecute.mockImplementation(async (_sel, _messages, _user, parse) =>
    ({ success: true, result: (parse as (raw: string) => unknown)(JSON.stringify(raw)) }) as never)

const EPISODE = { summary: 'The plan', narrative: 'They planned it.', entities: [], importance: 0.7, when: null, narrativeTime: null }

/** The planning, an established fact, Winifred's arrival at 10:05, and what followed. */
const BEFORE = [said('plan', 1, ODALYS), said('agree', 2, BERTRAM), said('fact', 3, BERTRAM, { isEstablishedFact: true })]
const AFTER = [said('hello', 6, WINIFRED), said('tea', 7, ODALYS), said('cake', 8, WINIFRED)]

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue({
    memories: { findByCharacterAndSourceMessageIds: jest.fn(async () => []), addRelatedMemoryIds: jest.fn(async () => []) },
  } as never)
  let id = 0
  mockAdmitRow.mockImplementation(async () => admissionOutcome('insert', { id: `mem-${++id}`, relatedMemoryIds: [] }))
  answer([EPISODE])
})

describe('the episode pass', () => {
  const run = (window: MessageEvent[], participants: ChatParticipantBase[], messages = window) =>
    runFoldPass(ctxFor(messages, participants), 'episode-fold', { windowMessages: window })

  it('gives a late joiner no episode of a stretch wholly before its join; the others keep theirs', async () => {
    const result = await run(BEFORE, seats({ createdAt: t(5) }), [...BEFORE, ...AFTER])
    expect(reads()).toEqual([['plan', 'agree', 'fact']])
    expect(rows().map(r => r.characterId)).toEqual(['c-odalys', 'c-bertram'])
    expect(result.cursorAdvancedTo).toBe('fact')
  })

  it('reads the late joiner only what followed its join, and the established fact', async () => {
    await run([...BEFORE, ...AFTER], seats({ createdAt: t(5) }))
    expect(reads()).toEqual([
      ['plan', 'agree', 'fact', 'hello', 'tea', 'cake'],
      ['fact', 'hello', 'tea', 'cake'],
    ])
    expect(rows().map(r => r.characterId)).toEqual(['c-odalys', 'c-bertram', 'c-winifred'])
    // An undated episode happened at the start of what its holder read, never before it came.
    expect(rowsOf(ODALYS)[0]).toMatchObject({ sourceMessageId: 'cake', occurredAt: t(1) })
    expect(rowsOf(WINIFRED)[0]).toMatchObject({ sourceMessageId: 'cake', occurredAt: t(6) })
  })

  it('makes one call for everyone when the newcomer was given the history', async () => {
    await run([...BEFORE, ...AFTER], seats({ createdAt: t(5), hasHistoryAccess: true }))
    expect(reads()).toEqual([['plan', 'agree', 'fact', 'hello', 'tea', 'cake']])
    expect(rows()).toHaveLength(3)
  })

  it('begins at the return for a character removed and added back', async () => {
    const all = [
      said('early', 1, WINIFRED), said('plan', 2, ODALYS),
      host('bye', 3, WINIFRED, 'removed'), said('away', 4, BERTRAM),
      host('back', 5, WINIFRED, 'active'), said('hello', 6, WINIFRED),
    ]
    await run(all, seats({}))
    expect(reads()).toEqual([['early', 'plan', 'away', 'hello'], ['hello']])
    expect(rowsOf(WINIFRED)).toHaveLength(1)
  })

  it('cuts nothing from an imported transcript, whose seats are all dated at the import', async () => {
    await run([...BEFORE, ...AFTER], seats({}, { createdAt: t(30) }))
    expect(reads()).toHaveLength(1)
    expect(rows()).toHaveLength(3)
  })

  describe.each([1, 4])('at the hourly cap, with %i call(s) at once', (modelCallsAtOnce) => {
    const all = [...BEFORE, ...AFTER]
    const capped = async (...who: TestSeat[]) => {
      const ctx = ctxFor(all, seats({ createdAt: t(5) }), {
        limits: { enabled: true, maxPerHour: 5 },
        recentAdmissions: Object.fromEntries(who.map(s => [s.characterId, 5])),
        modelCallsAtOnce,
      })
      const result = await runFoldPass(ctx, 'episode-fold', { windowMessages: all })
      return { result, cursor: (await ctx.cursors.read('episode-fold')).afterMessageId }
    }

    it('gives the others their episode when only the late joiner is capped', async () => {
      const { result, cursor } = await capped(WINIFRED)
      expect(result).toMatchObject({ rateDeferred: false, calls: 1, slices: 1 })
      expect(reads()).toEqual([['plan', 'agree', 'fact', 'hello', 'tea', 'cake']])
      expect(rows().map(r => r.characterId)).toEqual(['c-odalys', 'c-bertram'])
      expect(cursor).toBe('cake')
    })

    it('gives the late joiner its episode when only the others are capped', async () => {
      const { cursor } = await capped(ODALYS, BERTRAM)
      expect(reads()).toEqual([['fact', 'hello', 'tea', 'cake']])
      expect(rows().map(r => r.characterId)).toEqual(['c-winifred'])
      expect(cursor).toBe('cake')
    })

    it('leaves the stretch for later when everyone is capped', async () => {
      const { result, cursor } = await capped(ODALYS, BERTRAM, WINIFRED)
      expect(result).toMatchObject({ rateDeferred: true, skippedReason: 'rate-limited', slicesDeferred: 1 })
      expect(mockExecute).not.toHaveBeenCalled()
      expect(cursor).toBeNull()
    })
  })

  it('leaves the stretch unread when the transcript cannot be read', async () => {
    const ctx = ctxFor(BEFORE, seats({ createdAt: t(5) }))
    ctx.messages = async () => { throw new Error('unreadable') }
    const result = await runFoldPass(ctx, 'episode-fold', { windowMessages: BEFORE })
    expect(result).toMatchObject({ skippedReason: 'error', cursorAdvancedTo: null })
    expect(mockExecute).not.toHaveBeenCalled()
  })
})

describe('the fold OTHER pass', () => {
  const run = (messages: MessageEvent[], participants: ChatParticipantBase[]) =>
    runFoldPass(ctxFor(messages, participants), 'other-fold', { windowMessages: messages })

  beforeEach(() => answer([{ subjectIndex: 1, content: 'a', summary: 'a', importance: 0.6 }]))

  it('shows the late joiner only what followed its join, and the established fact', async () => {
    await run([...BEFORE, ...AFTER], seats({ createdAt: t(5) }))
    const whole = ['plan', 'agree', 'fact', 'hello', 'tea', 'cake']
    expect(observed()).toEqual({ 'c-odalys': whole, 'c-bertram': whole, 'c-winifred': ['fact', 'hello', 'tea', 'cake'] })
  })

  it('asks it only about those whose lines it may read', async () => {
    await run([said('plan', 1, BERTRAM), ...AFTER], seats({ createdAt: t(5) }))
    expect(rowsOf(WINIFRED).map(r => r.aboutCharacterId)).toEqual(['c-odalys'])
    expect(rowsOf(ODALYS).map(r => r.aboutCharacterId)).toEqual(['c-bertram'])
  })

  it('does not ask a returned character about a stretch from its earlier stay', async () => {
    const stay = [said('early', 1, WINIFRED), said('plan', 2, ODALYS), said('fact', 2, WINIFRED, { isEstablishedFact: true })]
    const all = [...stay, host('bye', 3, WINIFRED, 'removed'), host('back', 5, WINIFRED, 'active'), said('hello', 6, WINIFRED)]
    await runFoldPass(ctxFor(all, seats({})), 'other-fold', { windowMessages: stay })
    expect(Object.keys(observed())).toEqual(['c-odalys'])
  })

  it('changes nothing for a character given the history, or in an imported chat', async () => {
    for (const participants of [seats({ createdAt: t(5), hasHistoryAccess: true }), seats({}, { createdAt: t(30) })]) {
      mockExecute.mockClear()
      await run([...BEFORE, ...AFTER], participants)
      expect(observed()['c-winifred']).toEqual(['plan', 'agree', 'fact', 'hello', 'tea', 'cake'])
    }
  })
})

describe('historyCutOf', () => {
  const cutOf = (messages: MessageEvent[], participants: ChatParticipantBase[], through?: string) =>
    historyCutOf(ctxFor(messages, participants), 'c-winifred', through)

  it('lets either of two seats grant access', async () => {
    const late = seats({ createdAt: t(5) })
    const second = (over: Partial<ChatParticipantBase>) => [...late, { ...late[2], id: 's-winifred-2', ...over }]
    expect(await cutOf(BEFORE, second({ createdAt: t(3) }))).toBe(t(3))
    expect(await cutOf(BEFORE, second({ hasHistoryAccess: true }))).toBeNull()
  })

  it('reads a turn of an earlier stay as the seat stood then', async () => {
    const all = [
      said('early', 6, WINIFRED), host('bye', 7, WINIFRED, 'removed'),
      host('back', 9, WINIFRED, 'active'), said('hello', 10, WINIFRED),
    ]
    const participants = seats({ createdAt: t(5) })
    expect(await cutOf(all, participants, 'early')).toBe(t(5))
    expect(await cutOf(all, participants, 'bye')).toBe(t(5))
    expect(await cutOf(all, participants, 'hello')).toBe(t(9))
    expect(await cutOf(all, participants)).toBe(t(9))
  })
})

describe('transcriptVisibleTo with a history cut', () => {
  const USER: TestSeat = { characterId: 'c-user', name: 'Ula', participantId: 's-user', isUser: true }
  const everyone = [USER, ODALYS, BERTRAM, WINIFRED]
  const characters = new Map(everyone.map(s => [s.characterId, { id: s.characterId, name: s.name } as unknown as Character]))
  const turn = (messages: MessageEvent[]) =>
    buildTurnTranscript(messages, participantsFor(everyone), characters, { turnOpenerMessageId: 'open' })

  it('leaves out the opener and the lines from before the join', () => {
    const whole = turn([said('open', 1, USER), ...BEFORE.slice(1), ...AFTER])
    const heard = transcriptVisibleTo(whole, 's-winifred', t(5))
    expect(heard.userMessage).toBeNull()
    // Bertram's fact stays; his ordinary line does not.
    expect(heard.characterSlices.map(s => s.text)).toEqual(['say-fact', 'say-hello\n\nsay-cake', 'say-tea'])
    expect(transcriptVisibleTo(whole, 's-odalys', null)).toBe(whole)
  })

  it('keeps an opener posted as established fact', () => {
    const heard = transcriptVisibleTo(turn([said('open', 1, USER, { isEstablishedFact: true }), ...AFTER]), 's-winifred', t(5))
    expect(heard.userMessage).toContain('say-open')
  })
})
