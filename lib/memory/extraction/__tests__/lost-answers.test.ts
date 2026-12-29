/**
 * A stretch whose answer could not be read whole is not marked as read.
 *
 * The provider is stubbed below the real cheap-LLM executor, so an answer that
 * is cut off, is prose, or is empty arrives the way a provider's does: as a
 * finished call. A turn's job then admits nothing, leaves its cursor and fails
 * for a retry; its last attempt keeps the finished items and takes the turn as
 * read. A fold, which has no last attempt, reads the stretch again in halves
 * down to one turn.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/memory/admission', () => require('../../../../__tests__/helpers/admission-mock').admissionModuleMock())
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
jest.mock('@/lib/services/api-key.service', () => ({ getApiKeyForCheapLLMSelection: jest.fn(async () => 'sk-test') }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => undefined) }))
jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({ recordModerationRefusal: jest.fn(async () => undefined) }))
jest.mock('@/lib/memory/cheap-llm-tasks/fallback', () => ({ buildCheapFallbackSelections: jest.fn(async () => []) }))
jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(async (provider: string) => ({
    streamMessage: (params: { messages: Array<{ content: string }> }) =>
      jest.requireActual('../../../../__tests__/helpers/cheap-llm-stream').answerAsStream(mockAnswer(provider, params.messages)),
  })),
}))
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})

import { getRepositories } from '@/lib/repositories/factory'
import { buildExtractionContext, runFoldPass, type ExtractionContext } from '@/lib/memory/extraction'
import { buildCheapFallbackSelections } from '@/lib/memory/cheap-llm-tasks/fallback'
import { memoryCursorStore } from '@/lib/memory/extraction/cursors'
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction'
import { enqueueMemoryExtraction, recordTurnReadThrough } from '@/lib/background-jobs/queue-service'
import type { ExtractionCursorMap } from '@/lib/schemas/memory-extraction-cursor.types'
import type { MessageEvent } from '@/lib/schemas/types'
import { admissionOutcome, mockAdmitRow } from '../../../../__tests__/helpers/admission-mock'
import { makeExtractionContext, seatMessage, type TestSeat } from '../../../../__tests__/helpers/extraction-context'

const ODALYS: TestSeat = { characterId: 'c-odalys', name: 'Odalys', participantId: 's-odalys' }
const BERTRAM: TestSeat = { characterId: 'c-bertram', name: 'Bertram', participantId: 's-bertram' }
const USER: TestSeat = { characterId: 'c-user', name: 'Winifred', participantId: 's-user', isUser: true }

const t = (minute: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + minute * 60_000).toISOString()
const said = (id: string, minute: number, seat: TestSeat) => seatMessage(id, seat, `say-${id}`, t(minute))

interface Answer { content: string; finishReason?: string }
interface Reading { provider: string; ids: string[] }
let readings: Reading[]
let answerFor: (reading: Reading) => Answer | Error

async function mockAnswer(provider: string, messages: Array<{ content: string }>) {
  const ids = [...messages.map(m => m.content).join('\n').matchAll(/say-(\w+)/g)].map(m => m[1])
  const reading = { provider, ids }
  readings.push(reading)
  const answer = answerFor(reading)
  if (answer instanceof Error) throw answer
  return { finishReason: 'stop', ...answer, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
}

const item = (words: string, extra: Record<string, unknown> = {}) =>
  ({ subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, ...extra })
const list = (...items: unknown[]): Answer => ({ content: JSON.stringify(items) })
/** A whole answer in words of its own, so no two memories have the same text. */
const wholeAnswer = (): Answer => list(item(`Telling ${readings.length}`))
/** Two finished items, and a third the answer broke off in. The third would take the event slot. */
const cutOff = (finishReason = 'length'): Answer => ({
  content: `[${JSON.stringify(item('First'))}, ${JSON.stringify(item('Second'))}, {"subjectIndex": 1, "kind": "episodic", "entities": ["Harbor"], "content": "They will sail at`,
  finishReason,
})
const timedOut = () => new Error('Request timed out.')

/** Give the failed route a second profile to fall back to. */
const standInAnswers = () => jest.mocked(buildCheapFallbackSelections).mockResolvedValue([
  { provider: 'STANDIN', modelName: 'second', connectionProfileId: 'profile-2', isLocal: false } as never,
])

const formed = () => mockAdmitRow.mock.calls.map(c => (c[0] as { content: string }).content)

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(buildCheapFallbackSelections).mockResolvedValue([])
  readings = []
  answerFor = wholeAnswer
  jest.mocked(getRepositories).mockReturnValue({
    connections: { findById: jest.fn(async () => ({ id: 'profile-1' })) },
    chats: { updateMessage: jest.fn(async () => undefined) },
    memories: { findByCharacterAndSourceMessageIds: jest.fn(async () => []), addRelatedMemoryIds: jest.fn(async () => []) },
  } as never)
  let id = 0
  mockAdmitRow.mockImplementation(async () => admissionOutcome('insert', { id: `mem-${++id}`, relatedMemoryIds: [] }))
})

/** A job as the dispatcher treats it: its cursor writes are applied when it returns and dropped when it throws. */
function jobRunner(committed: ExtractionCursorMap, messages: MessageEvent[], route: Partial<ExtractionContext['route']> = {}) {
  return async (payload: Record<string, unknown> = {}, attempts = 1): Promise<void> => {
    const ctx = makeExtractionContext({
      seats: [ODALYS, BERTRAM], messages, mode: { otherPass: 'hybrid', foldCandidatesPerSubject: 3 },
      chat: { summaryAnchorMessageIds: messages.map(m => m.id) },
    })
    const cursors = memoryCursorStore('chat-1', committed)
    jest.mocked(buildExtractionContext).mockResolvedValue({ ...ctx, cursors, route: { ...ctx.route, ...route } })
    await handleMemoryExtraction({
      id: 'job-1', type: 'MEMORY_EXTRACTION', attempts, maxAttempts: 3,
      payload: { chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: 'profile-1', ...payload },
    } as never)
    Object.assign(committed, cursors.snapshot())
  }
}

describe('a turn whose answer is not whole', () => {
  const messages = [said('m1', 1, ODALYS), said('m2', 2, BERTRAM)]

  it.each<[string, Answer]>([
    ['is cut off at the output limit', cutOff()],
    ['is cut off by a server that says nothing of it', cutOff('stop')],
    ['is prose', { content: 'Nothing here seems worth keeping, I would say.' }],
    ['is an object of another shape', { content: '{"memories": [{"content": "They will sail at dawn"}]}' }],
    ['is empty', { content: '' }],
  ])('fails its job and leaves its cursor when the answer %s, and the retry forms each memory once', async (_name, answer) => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages)
    answerFor = () => (readings.length === 2 ? answer : wholeAnswer())
    await expect(run()).rejects.toThrow('memory-extraction')
    expect(committed).toEqual({})
    expect(formed()).toEqual([])

    answerFor = wholeAnswer
    await run({}, 2)
    expect(committed.turn).toBe('m2')
    // SELF and OTHER for two characters, each once.
    expect(formed()).toHaveLength(4)
  })

  const withUncensoredRoute = {
    uncensoredFallback: {
      conciergePolicy: { failoverAllowed: true, desk: { textProfileId: 'open' } },
      availableProfiles: [{ id: 'open', name: 'Open', provider: 'GROK', modelName: 'grok-open', isDangerousCompatible: true }],
    } as never,
  }

  it('is not whole either when the uncensored route came back empty too', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages, withUncensoredRoute)
    answerFor = () => ({ content: '' })
    await expect(run()).rejects.toThrow('memory-extraction')
    expect(readings.some(r => r.provider === 'GROK')).toBe(true)
    expect(committed).toEqual({})

    // A refusal the provider stated is an answer: asking again would bring it again.
    answerFor = () => ({ content: '', finishReason: 'content_filter' })
    await run({}, 2)
    expect(committed.turn).toBe('m2')
    expect(formed()).toEqual([])
  })

  it('is not whole either when the answer was empty and the uncensored route then failed', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages, withUncensoredRoute)
    let empty: Answer = { content: '' }
    let failure = new Error('401 Unauthorized')
    answerFor = r => (r.provider === 'GROK' ? failure : empty)
    await expect(run()).rejects.toThrow('memory-extraction')
    expect(readings.some(r => r.provider === 'GROK')).toBe(true)
    expect(committed).toEqual({})
    expect(formed()).toEqual([])

    // A refusal that either route stated is an answer.
    failure = new Error('400 Your request was rejected by our safety system')
    await run({}, 2)
    expect(committed.turn).toBe('m2')
    delete committed.turn
    failure = new Error('401 Unauthorized')
    empty = { content: '', finishReason: 'content_filter' }
    await run({}, 2)
    expect(committed.turn).toBe('m2')
    expect(formed()).toEqual([])
  })

  it('is not whole either when the route failed and its stand-in came back empty', async () => {
    standInAnswers()
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages)
    let finishReason = 'stop'
    answerFor = r => (r.provider === 'STANDIN' ? { content: '', finishReason } : new Error('401 Unauthorized'))
    await expect(run()).rejects.toThrow('memory-extraction')
    expect(readings.some(r => r.provider === 'STANDIN')).toBe(true)
    expect(committed).toEqual({})
    expect(formed()).toEqual([])

    finishReason = 'content_filter'
    await run({}, 2)
    expect(committed.turn).toBe('m2')
  })

  it.each<[string, Answer]>([
    ['an empty list', { content: '[]' }],
    ['a stated refusal', { content: '', finishReason: 'content_filter' }],
    ['one item without its list', { content: JSON.stringify(item('Alone')) }],
  ])('is read when the answer is %s', async (_name, answer) => {
    const committed: ExtractionCursorMap = {}
    answerFor = () => answer
    await jobRunner(committed, messages)()
    expect(committed.turn).toBe('m2')
    expect(readings).toHaveLength(4)
  })

  it('keeps the whole items of a cut-off list on the last attempt, never the one it broke off in, and is then read', async () => {
    const committed: ExtractionCursorMap = {}
    answerFor = () => cutOff()
    await jobRunner(committed, messages)({}, 3)
    expect(formed()).toEqual(Array.from({ length: 4 }, () => ['First', 'Second']).flat())
    expect(committed.turn).toBe('m2')
    expect(recordTurnReadThrough).toHaveBeenCalledWith(expect.anything(), ['m1', 'm2'])
  })

  it('stays unread on the last attempt when another of its calls timed out', async () => {
    const committed: ExtractionCursorMap = {}
    answerFor = () => (readings.length === 1 ? cutOff() : timedOut())
    await expect(jobRunner(committed, messages)({}, 3)).rejects.toThrow('timed out')
    expect(committed).toEqual({})
  })

  it.each<[string, () => Answer, number]>([
    ['cut off', cutOff, 2],
    ['prose', () => ({ content: 'I am sorry, I cannot help with that.' }), 0],
  ])('does not make the next speaker of a room read it again when every answer is %s', async (_name, answer, itemsEach) => {
    const room = [said('m1', 1, ODALYS), said('m2', 2, BERTRAM), said('m3', 3, ODALYS), said('m4', 4, BERTRAM)]
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, room)
    answerFor = () => answer()
    // SELF for the line's speaker and OTHER for its hearer. The second job has one
    // more: a speaker new to the room observes what was said before it spoke.
    const calls = { m1: 1, m2: 3, m3: 2, m4: 2 }
    for (const [id, count] of Object.entries(calls)) {
      for (const attempt of [1, 2, 3]) {
        readings = []
        mockAdmitRow.mockClear()
        const job = run({ extractionAnchorMessageId: id }, attempt)
        if (attempt < 3) await expect(job).rejects.toThrow('not in the form it asked for')
        else await job
        expect(readings).toHaveLength(count)
        expect(formed()).toHaveLength(attempt < 3 ? 0 : count * itemsEach)
      }
      expect(committed.turn).toBe(id)
    }
  })
})

describe.each(['other-fold', 'episode-fold'] as const)('a %s slice whose answer is not whole', pass => {
  /** Four turns, each the user's line and a reply. */
  const turns = Array.from({ length: 4 }, (_, i) => [
    said(`u${i + 1}`, i * 2, USER), said(`r${i + 1}`, i * 2 + 1, ODALYS),
  ]).flat()
  const ctxFor = (extra: Parameters<typeof makeExtractionContext>[0] = {}) =>
    makeExtractionContext({ seats: [USER, ODALYS], messages: turns, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, ...extra })
  /** The distinct stretches read (an OTHER stretch is read once per observer). */
  const stretches = () => [...new Set(readings.map(r => r.ids.join(' ')))]

  it('is read again in halves, and each part that is read whole forms its memories once', async () => {
    const ctx = ctxFor()
    answerFor = r => (r.ids.length > 4 ? cutOff() : list(item(r.ids.join(' '))))
    const result = await runFoldPass(ctx, pass, { windowMessages: turns })
    expect(stretches()).toEqual(['u1 r1 u2 r2 u3 r3 u4 r4', 'u1 r1 u2 r2', 'u3 r3 u4 r4'])
    expect(result).toMatchObject({ cursorAdvancedTo: 'r4', timedOut: 0, withheld: false, slicesDeferred: 0, slices: 2 })
    expect(new Set(formed())).toEqual(new Set(['u1 r1 u2 r2', 'u3 r3 u4 r4']))
    // Two holders, two stretches.
    expect(formed()).toHaveLength(4)
  })

  it('is halved down to one turn when it is always cut off, keeps the whole items there, and ends', async () => {
    const ctx = ctxFor()
    answerFor = () => cutOff()
    const result = await runFoldPass(ctx, pass, { windowMessages: turns })
    expect(stretches()).toEqual([
      'u1 r1 u2 r2 u3 r3 u4 r4', 'u1 r1 u2 r2', 'u1 r1', 'u2 r2', 'u3 r3 u4 r4', 'u3 r3', 'u4 r4',
    ])
    expect(result).toMatchObject({ cursorAdvancedTo: 'r4', timedOut: 0, slices: 4 })
    expect(formed()).toHaveLength(4 * 2 * 2)
    expect(new Set(formed())).toEqual(new Set(['First', 'Second']))
  })

  it('stops where a part of it timed out, with the parts before it read', async () => {
    const ctx = ctxFor()
    answerFor = r => (r.ids.length > 4 ? { content: '' } : r.ids[0] === 'u3' ? timedOut() : wholeAnswer())
    const result = await runFoldPass(ctx, pass, { windowMessages: turns })
    expect(result.timedOut).toBeGreaterThan(0)
    expect(result.cursorAdvancedTo).toBe('r2')
    expect(formed()).toHaveLength(2)
  })

  it('leaves the rest to another run when nothing is ever answered in the right shape', async () => {
    const long = Array.from({ length: 240 }, (_, i) => said(`h${i + 1}`, i, i % 2 ? BERTRAM : ODALYS))
    const committed: ExtractionCursorMap = {}
    answerFor = () => ({ content: 'I am afraid I cannot make a list of that.' })
    await jobRunner(committed, long)({ pass, ignoreIdle: true })
    // Progress was made, the job completed, and its successor goes on from there.
    const at = Number(committed[pass]!.slice(1))
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(60)
    expect(stretches().length).toBeLessThan(40)
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(expect.objectContaining({ pass, cursor: committed[pass] }), { keepWaitingPayload: true })
    expect(formed()).toEqual([])
  })

  it('keeps its whole items and goes on in a dry run, which reads nothing twice', async () => {
    answerFor = () => cutOff()
    const result = await runFoldPass(ctxFor({ dryRun: true }), pass, { windowMessages: turns })
    expect(stretches()).toHaveLength(1)
    expect(result.cursorAdvancedTo).toBe('r4')
    expect(result.admitted).toHaveLength(4)
  })
})

it('admits nothing from a single turn when another call over it timed out', async () => {
  const messages = [said('u1', 0, USER), said('r1', 1, ODALYS), said('r2', 2, BERTRAM)]
  const ctx = makeExtractionContext({
    seats: [USER, ODALYS, BERTRAM], messages, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, modelCallsAtOnce: 1,
  })
  answerFor = () => (readings.length === 1 ? cutOff() : timedOut())
  const result = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
  expect(result.cursorAdvancedTo).toBeNull()
  expect(result.timedOut).toBeGreaterThan(0)
  expect(formed()).toEqual([])
})

it('takes a call that timed out as timed out when its stand-in came back empty, also over a single turn', async () => {
  standInAnswers()
  const messages = [said('u1', 0, USER), said('r1', 1, ODALYS), said('r2', 2, BERTRAM)]
  const ctx = makeExtractionContext({
    seats: [USER, ODALYS, BERTRAM], messages, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, modelCallsAtOnce: 1,
  })
  answerFor = r => (r.provider === 'STANDIN' ? { content: '' } : readings.length === 1 ? wholeAnswer() : timedOut())
  const result = await runFoldPass(ctx, 'other-fold', { windowMessages: messages })
  expect(result).toMatchObject({ cursorAdvancedTo: null, notWhole: 0 })
  expect(result.timedOut).toBeGreaterThan(0)
  expect(formed()).toEqual([])
})
