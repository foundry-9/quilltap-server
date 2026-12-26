/**
 * A model call lost to a timeout never makes another character remember one
 * thing twice (#1113). Admission commits at once, while progress is recorded
 * per slice or per job, so a window that lost a call is asked again whole:
 * nothing of it may have been admitted the first time.
 *
 * The model here words its answer differently on every call, so admission has
 * no identical text to fall back on: every memory in the book is one admission.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}))
jest.mock('@/lib/memory/admission', () => require('../../../../helpers/admission-mock').admissionModuleMock())
jest.mock('@/lib/memory/extraction', () => ({
  ...jest.requireActual('@/lib/memory/extraction'),
  buildExtractionContext: jest.fn(),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueMemoryExtraction: jest.fn(async () => 'job-next'),
  turnExtractionWaitUntil: jest.fn(async () => null),
  recordTurnReadThrough: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/system-events.service', () => ({ createMemoryExtractionEvent: jest.fn() }))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn(async () => ({ cost: 0 })) }))
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})

import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { CheapLLMTaskLostError } from '@/lib/memory/cheap-llm-tasks'
import { buildExtractionContext, runFoldPass, runTurnPasses } from '@/lib/memory/extraction'
import { memoryCursorStore } from '@/lib/memory/extraction/cursors'
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction'
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service'
import type { ExtractionCursorMap } from '@/lib/schemas/memory-extraction-cursor.types'
import type { MessageEvent } from '@/lib/schemas/types'
import type { TurnTranscript } from '@/lib/services/chat-message/turn-transcript'
import { admissionOutcome, mockAdmitRow } from '../../../../helpers/admission-mock'
import { makeExtractionContext, participantsFor, seatMessage, type TestSeat } from '../../../../helpers/extraction-context'

const mockExecute = jest.mocked(executeCheapLLMTask)

const ODALYS: TestSeat = { characterId: 'c-odalys', name: 'Odalys', participantId: 's-odalys' }
const BERTRAM: TestSeat = { characterId: 'c-bertram', name: 'Bertram', participantId: 's-bertram' }
const WINIFRED: TestSeat = { characterId: 'c-winifred', name: 'Winifred', participantId: 's-winifred' }

const t = (minute: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + minute * 60_000).toISOString()
const said = (id: string, minute: number, seat: TestSeat) => seatMessage(id, seat, `say-${id}`, t(minute))

interface Call { holder: string | undefined; task: string | undefined; ids: string[] }
let calls: Call[]

/** A model that never words an answer the same way twice; `lost` decides which calls time out. */
function model(lost: (call: Call) => boolean = () => false): void {
  mockExecute.mockImplementation(async (_sel, messages, _user, parse, task, _chat, _msg, _fb, _max, holder) => {
    const ids = [...(messages as Array<{ content: string }>).map(m => m.content).join('\n').matchAll(/say-(\w+)/g)].map(m => m[1])
    const call = { holder, task, ids }
    calls.push(call)
    if (lost(call)) return { success: false, timedOut: true, error: 'timed out' } as never
    const words = `They will sail at dawn, telling ${calls.length}`
    const raw = JSON.stringify([
      { subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: [] },
    ])
    return { success: true, result: (parse as (raw: string) => unknown)(raw) } as never
  })
}

const holders = () => mockAdmitRow.mock.calls.map(c => (c[0] as { characterId: string }).characterId)

beforeEach(() => {
  jest.clearAllMocks()
  calls = []
  jest.mocked(getRepositories).mockReturnValue({
    connections: { findById: jest.fn(async () => ({ id: 'profile-1' })) },
    chats: { updateMessage: jest.fn(async () => undefined) },
    memories: { findByCharacterAndSourceMessageIds: jest.fn(async () => []), addRelatedMemoryIds: jest.fn(async () => []) },
  } as never)
  let id = 0
  mockAdmitRow.mockImplementation(async () => admissionOutcome('insert', { id: `mem-${++id}`, relatedMemoryIds: [] }))
})

describe.each([1, 4])('a fold slice that lost a call, with %i call(s) at once', (modelCallsAtOnce) => {
  const messages = [said('m1', 1, ODALYS), said('m2', 2, BERTRAM)]
  const ctxFor = () => makeExtractionContext({
    seats: [ODALYS, BERTRAM], messages, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, modelCallsAtOnce,
  })

  it('admits no observer\'s memories, and each once when it is read again', async () => {
    const ctx = ctxFor()
    model(c => c.holder === 'c-bertram')
    const first = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
    expect(first).toMatchObject({ timedOut: 1, cursorAdvancedTo: null, admitted: [] })
    expect(holders()).toEqual([])
    // Bertram's call had a second chance; Odalys was asked once.
    expect(calls.map(c => c.holder)).toEqual(['c-odalys', 'c-bertram', 'c-bertram'])

    model()
    const second = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
    expect(holders()).toEqual(['c-odalys', 'c-bertram'])
    expect(second).toMatchObject({ timedOut: 0, cursorAdvancedTo: 'm2' })
  })

  it.each([['other-fold', 'c-odalys'], ['episode-fold', null]] as const)('keeps what was answered in a dry run of %s', async (pass, only) => {
    // The episode pass makes a second call for the late joiner; that is the one lost.
    const seats = only ? [ODALYS, BERTRAM] : [ODALYS, BERTRAM, WINIFRED]
    const all = only ? messages : [...messages, said('m3', 6, WINIFRED), said('m4', 7, ODALYS)]
    const ctx = makeExtractionContext({
      seats, messages: all, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, modelCallsAtOnce, dryRun: true,
      chat: {
        participants: participantsFor(seats).map(p => ({ ...p, hasHistoryAccess: false, createdAt: p.id === 's-winifred' ? t(5) : t(0) })),
      },
    })
    model(c => (only ? c.holder === 'c-bertram' : c.ids[0] === 'm3'))
    const result = await runFoldPass(ctx, pass, { windowMessages: all })
    expect(result.admitted.map(a => a.candidate.subject.holderId)).toEqual(only ? [only] : ['c-odalys', 'c-bertram'])
    // Still a lost slice: counted, and the cursor stays before it.
    expect(result).toMatchObject({ timedOut: 1, cursorAdvancedTo: null, createdIds: [] })
  })

  it('is read whole in one run when the lost call answers the second time, in call order', async () => {
    const ctx = ctxFor()
    let odalysAsked = 0
    model(c => c.holder === 'c-odalys' && ++odalysAsked === 1)
    const result = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
    expect(result).toMatchObject({ timedOut: 0, cursorAdvancedTo: 'm2' })
    expect(holders()).toEqual(['c-odalys', 'c-bertram'])
  })

  it('is not asked again within the run when no call answered', async () => {
    model(() => true)
    const result = await runFoldPass(ctxFor(), 'other-fold', { windowMessages: messages })
    expect(result.timedOut).toBe(2)
    expect(calls).toHaveLength(2)
  })

  it('admits nothing when a call threw', async () => {
    const ctx = ctxFor()
    model()
    const answers = mockExecute.getMockImplementation()!
    mockExecute.mockImplementation(async (...args) => {
      if (args[9] === 'c-bertram') throw new Error('socket hang up')
      return answers(...args)
    })
    const result = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
    expect(result).toMatchObject({ skippedReason: 'error', cursorAdvancedTo: null })
    expect(holders()).toEqual([])
  })

  it('gives each holder the episode once when a late joiner\'s call was lost', async () => {
    const all = [...messages, said('m3', 6, WINIFRED), said('m4', 7, ODALYS)]
    const seats = [ODALYS, BERTRAM, WINIFRED]
    const ctx = makeExtractionContext({
      seats, messages: all, modelCallsAtOnce,
      chat: {
        participants: participantsFor(seats).map(p => ({ ...p, hasHistoryAccess: false, createdAt: p.id === 's-winifred' ? t(5) : t(0) })),
      },
    })
    model(c => c.ids[0] === 'm3')
    const first = await runFoldPass(ctx, 'episode-fold', { windowMessages: all })
    expect(first).toMatchObject({ timedOut: 1, cursorAdvancedTo: null })
    expect(holders()).toEqual([])

    model()
    await runFoldPass(ctx, 'episode-fold', { windowMessages: all })
    expect(holders()).toEqual(['c-odalys', 'c-bertram', 'c-winifred'])
  })
})

/**
 * A job as the dispatcher treats it: its cursor writes are buffered, applied
 * when the handler returns and dropped when it throws. Admissions stand.
 */
function jobRunner(committed: ExtractionCursorMap, messages: MessageEvent[], modelCallsAtOnce = 1) {
  return async (payload: Record<string, unknown>, attempts = 1): Promise<void> => {
    const ctx = makeExtractionContext({
      seats: [ODALYS, BERTRAM], messages, modelCallsAtOnce, mode: { otherPass: 'hybrid', foldCandidatesPerSubject: 3 },
      chat: { summaryAnchorMessageIds: messages.map(m => m.id) },
    })
    const cursors = memoryCursorStore('chat-1', committed)
    jest.mocked(buildExtractionContext).mockResolvedValue({ ...ctx, cursors })
    await handleMemoryExtraction({
      id: 'job-1', type: 'MEMORY_EXTRACTION', attempts, maxAttempts: 3,
      payload: { chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: 'profile-1', ...payload },
    } as never)
    Object.assign(committed, cursors.snapshot())
  }
}

describe.each(['other-fold', 'episode-fold'] as const)('a %s catch-up over three slices', (pass) => {
  const messages = Array.from({ length: 150 }, (_, i) => said(`h${i + 1}`, i, i % 2 ? BERTRAM : ODALYS))

  it('keeps the slices it read when the third is lost, and its successor asks only the third', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages)
    model(c => c.ids[0] === 'h121')
    await run({ pass, ignoreIdle: true })
    expect(committed[pass]).toBe('h120')
    expect(enqueueMemoryExtraction).toHaveBeenCalledTimes(1)
    const successor = jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]
    expect(successor).toMatchObject({ pass, cursor: 'h120', ignoreIdle: true })
    const formed = holders().length

    calls = []
    model()
    await run(successor as never)
    expect(new Set(calls.map(c => c.ids[0]))).toEqual(new Set(['h121']))
    expect(committed[pass]).toBe('h150')
    // Two holders a slice, each once.
    expect(formed).toBe(4)
    expect(holders()).toHaveLength(6)
  })

  it('fails for a retry and writes nothing when the first is lost', async () => {
    const committed: ExtractionCursorMap = {}
    model(c => c.ids[0] === 'h1' && (pass === 'episode-fold' || c.holder === 'c-bertram'))
    await expect(jobRunner(committed, messages)({ pass, ignoreIdle: true })).rejects.toBeInstanceOf(CheapLLMTaskLostError)
    expect(committed).toEqual({})
    expect(holders()).toEqual([])
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
  })
})

describe.each([1, 4])('a turn that lost a call, with %i call(s) at once', (modelCallsAtOnce) => {
  const messages = [said('m1', 1, ODALYS), said('m2', 2, BERTRAM)]
  const bertramsOther = (c: Call) => c.task === 'memory-extraction-other' && c.holder === 'c-bertram'

  it('admits neither pass\'s memories, so the retry forms each once', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages, modelCallsAtOnce)
    model(bertramsOther)
    await expect(run({})).rejects.toBeInstanceOf(CheapLLMTaskLostError)
    expect(holders()).toEqual([])

    model()
    await run({}, 2)
    expect(holders()).toEqual(['c-odalys', 'c-bertram', 'c-odalys', 'c-bertram'])
    expect(committed.turn).toBe('m2')
  })

  it('keeps what was answered on the job\'s last attempt, which still fails', async () => {
    model(bertramsOther)
    await expect(jobRunner({}, messages, modelCallsAtOnce)({}, 3)).rejects.toBeInstanceOf(CheapLLMTaskLostError)
    expect(holders()).toEqual(['c-odalys', 'c-bertram', 'c-odalys'])
  })

  it('admits nothing when the OTHER pass cannot be planned, unless it is the last attempt', async () => {
    const transcript: TurnTranscript = {
      turnOpenerMessageId: null, userMessage: null, userCharacterId: undefined, userCharacterName: undefined, userCharacterPronouns: null,
      characterSlices: [ODALYS, BERTRAM].map((s, i) => ({
        characterId: s.characterId, characterName: s.name, text: 'At dawn.', contributingMessageIds: [`m${i + 1}`], lastMessageCreatedAt: t(i),
      })),
      latestAssistantMessageId: 'm2', turnTimestamp: t(1),
    }
    const ctx = {
      ...makeExtractionContext({ seats: [ODALYS, BERTRAM], messages, modelCallsAtOnce }),
      canonFor: async () => { throw new Error('vault unreadable') },
    }
    model()
    await expect(runTurnPasses(ctx, transcript)).rejects.toThrow('vault unreadable')
    expect(holders()).toEqual([])
    await expect(runTurnPasses(ctx, transcript, { keepPartial: true })).rejects.toThrow('vault unreadable')
    expect(holders()).toEqual(['c-odalys', 'c-bertram'])
  })
})
