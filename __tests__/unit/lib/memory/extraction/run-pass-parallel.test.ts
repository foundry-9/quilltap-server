/**
 * The pass runner's two phases (`lib/memory/extraction/run.ts`): a unit of
 * work's model calls go out together, through the context's gate, and
 * everything that decides or writes still happens one call at a time in the
 * original order. So the memories formed are the same at any gate width.
 */

jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({ executeCheapLLMTask: jest.fn() }))
jest.mock('@/lib/memory/admission', () => {
  const actual = jest.requireActual('@/lib/memory/admission')
  return { ...actual, admitCandidate: jest.fn(), linkBothWays: jest.fn(async () => []) }
})

import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { admitCandidate, type AdmissionOutcome } from '@/lib/memory/admission'
import { runTurnPasses, runFoldPass } from '@/lib/memory/extraction'
import type { TurnTranscript } from '@/lib/services/chat-message/turn-transcript'
import { makeExtractionContext, seatMessage, type TestSeat } from '../../../../helpers/extraction-context'

const mockExecute = jest.mocked(executeCheapLLMTask)
const mockAdmit = jest.mocked(admitCandidate)

const AMY: TestSeat = { characterId: 'amy', name: 'Amy' }
const BOB: TestSeat = { characterId: 'bob', name: 'Bob' }
const CHARLIE: TestSeat = { characterId: 'charlie', name: 'Charlie', isUser: true }

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function transcript(): TurnTranscript {
  return {
    turnOpenerMessageId: 'u1',
    userMessage: 'Shall we sail tomorrow?',
    userCharacterId: 'charlie',
    userCharacterName: 'Charlie',
    userCharacterPronouns: null,
    characterSlices: [
      { characterId: 'amy', characterName: 'Amy', text: 'I will bring the sextant.', contributingMessageIds: ['a1'], lastMessageCreatedAt: '2026-07-14T10:00:00.000Z' },
      { characterId: 'bob', characterName: 'Bob', text: 'I get seasick.', contributingMessageIds: ['b1'], lastMessageCreatedAt: '2026-07-14T10:01:00.000Z' },
    ],
    latestAssistantMessageId: 'b1',
    turnTimestamp: '2026-07-14T10:01:00.000Z',
  }
}

/** The model's raw answer for a call, by the task it was made for. */
function rawAnswer(taskType: string | undefined): string {
  if (taskType === 'memory-extraction-self') {
    return JSON.stringify([
      { content: 'I promised to bring the sextant.', summary: 'promised the sextant', importance: 0.8 },
      { content: 'I mean to check the tide tables.', summary: 'will check the tides', importance: 0.75 },
    ])
  }
  if (taskType === 'fold-episode-extraction') {
    return JSON.stringify([
      { narrative: 'The crew agreed to sail at dawn.', summary: 'agreed to sail at dawn', importance: 0.8, entities: ['Amy', 'Bob'] },
    ])
  }
  return JSON.stringify([
    { subjectIndex: 1, content: 'They plan to sail tomorrow.', summary: 'plans to sail', importance: 0.8 },
  ])
}

/**
 * A model whose calls stay in flight until released. `label` names each call
 * by its task and the character it is logged for.
 */
function heldModel() {
  const releases: Array<{ label: string; release: () => void }> = []
  const started: string[] = []
  let active = 0
  let peak = 0
  mockExecute.mockImplementation(async (_sel, _msgs, _user, parse, taskType, _chat, _a, _b, _c, logCharacterId) => {
    const label = `${taskType}:${logCharacterId ?? '-'}`
    started.push(label)
    active++
    peak = Math.max(peak, active)
    await new Promise<void>((resolve) => releases.push({ label, release: resolve }))
    active--
    return { success: true, result: parse(rawAnswer(taskType)), usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } } as never
  })
  return {
    started,
    peak: () => peak,
    /** Release every call in flight, latest first, until none are left. */
    async drainNewestFirst() {
      for (;;) {
        await tick()
        const next = releases.pop()
        if (!next) return
        next.release()
      }
    },
  }
}

/** A model that answers at once. */
function promptModel(): void {
  mockExecute.mockImplementation(async (_sel, _msgs, _user, parse, taskType) => (
    { success: true, result: parse(rawAnswer(taskType)), usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } } as never
  ))
}

/** Every candidate inserts; the order admission was asked in is the test's evidence. */
function everythingInserts(): void {
  let n = 0
  mockAdmit.mockImplementation(async (_candidate, _resolved, opts) => ({
    action: { kind: 'insert' as const },
    memory: opts?.dryRun ? null : ({ id: `new-${++n}` } as never),
    novelDetails: [],
    linkedIds: [],
    trace: { assessments: [], notes: [] } as never,
  } as AdmissionOutcome))
}

/** Who each admitted candidate was for and what it said, in the order admission was asked. */
const admissions = () => mockAdmit.mock.calls.map(c => `${c[0].subject.holderId}: ${c[0].summary}`)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('a turn\'s model calls go out together', () => {
  it('has every SELF and OTHER call in flight before any has answered', async () => {
    const model = heldModel()
    everythingInserts()
    const run = runTurnPasses(makeExtractionContext({ seats: [AMY, BOB, CHARLIE], modelCallsAtOnce: 8 }), transcript())
    await tick()
    // Two SELF calls (Amy, Bob) and two OTHER calls (Amy and Bob as observers), SELF first into the gate.
    expect(model.started).toHaveLength(4)
    expect(model.started.slice(0, 2).every(l => l.startsWith('memory-extraction-self'))).toBe(true)
    expect(model.started.slice(2).every(l => l.startsWith('memory-extraction-other'))).toBe(true)
    expect(mockAdmit).not.toHaveBeenCalled()
    await model.drainNewestFirst()
    await run
    expect(model.peak()).toBe(4)
  })

  it('keeps no more in flight than the gate allows', async () => {
    const model = heldModel()
    everythingInserts()
    const run = runTurnPasses(makeExtractionContext({ seats: [AMY, BOB, CHARLIE], modelCallsAtOnce: 2 }), transcript())
    await tick()
    expect(model.started).toHaveLength(2)
    await model.drainNewestFirst()
    await run
    expect(model.peak()).toBe(2)
    expect(model.started).toHaveLength(4)
  })

  it('admits in the same order whatever order the answers come back in', async () => {
    promptModel()
    everythingInserts()
    await runTurnPasses(makeExtractionContext({ seats: [AMY, BOB, CHARLIE], modelCallsAtOnce: 1 }), transcript())
    const oneAtATime = admissions()
    expect(oneAtATime.length).toBeGreaterThan(4)

    jest.clearAllMocks()
    const model = heldModel()
    everythingInserts()
    const run = runTurnPasses(makeExtractionContext({ seats: [AMY, BOB, CHARLIE], modelCallsAtOnce: 8 }), transcript())
    // The last call sent answers first, the first call last.
    await model.drainNewestFirst()
    const together = await run
    expect(admissions()).toEqual(oneAtATime)
    expect(together.calls).toBe(4)
    expect(together.usage.totalTokens).toBe(60)
  })
})

describe('a gate of one is the old behaviour to the letter', () => {
  it('makes each call only when its turn to be admitted comes', async () => {
    const order: string[] = []
    mockExecute.mockImplementation(async (_sel, _msgs, _user, parse, taskType, _chat, _a, _b, _c, logCharacterId) => {
      order.push(`call ${taskType}:${logCharacterId}`)
      return { success: true, result: parse(rawAnswer(taskType)) } as never
    })
    mockAdmit.mockImplementation(async (candidate) => {
      order.push(`admit ${candidate.subject.holderId}`)
      return { action: { kind: 'insert' }, memory: { id: 'm' }, novelDetails: [], linkedIds: [], trace: { assessments: [], notes: [] } } as never
    })
    await runTurnPasses(makeExtractionContext({ seats: [AMY, CHARLIE], modelCallsAtOnce: 1 }), transcript())
    // Amy's SELF call, her SELF memories, and only then her OTHER call.
    const selfCall = order.indexOf('call memory-extraction-self:amy')
    const lastSelfAdmit = order.lastIndexOf('admit amy', order.findIndex(o => o.startsWith('call memory-extraction-other')))
    const otherCall = order.findIndex(o => o.startsWith('call memory-extraction-other'))
    expect(selfCall).toBe(0)
    expect(lastSelfAdmit).toBeGreaterThan(selfCall)
    expect(otherCall).toBeGreaterThan(lastSelfAdmit)
  })

  it('does not make a call whose holder reached the hourly cap earlier in the same turn', async () => {
    promptModel()
    everythingInserts()
    const ctx = makeExtractionContext({
      seats: [AMY, CHARLIE],
      modelCallsAtOnce: 1,
      limits: { enabled: true, maxPerHour: 2, softStartFraction: 1, softFloor: 0.7 },
    })
    const result = await runTurnPasses(ctx, transcript())
    // SELF's two inserts put Amy at the cap; her OTHER call is never made.
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(result.calls).toBe(1)
    expect(admissions()).toEqual(['amy: promised the sextant', 'amy: will check the tides'])
  })
})

describe('the rate limit decides the same memories at any gate width', () => {
  it('does not use an answer whose holder reached the cap while the call was in flight', async () => {
    promptModel()
    everythingInserts()
    const ctx = makeExtractionContext({
      seats: [AMY, CHARLIE],
      modelCallsAtOnce: 4,
      limits: { enabled: true, maxPerHour: 2, softStartFraction: 1, softFloor: 0.7 },
    })
    const result = await runTurnPasses(ctx, transcript())
    // Same memories as one at a time: SELF's two, and nothing from OTHER.
    expect(admissions()).toEqual(['amy: promised the sextant', 'amy: will check the tides'])
    // The OTHER call had already gone out; it is counted, and said to be unused.
    expect(mockExecute).toHaveBeenCalledTimes(2)
    expect(result.calls).toBe(2)
    expect(result.debugLogs.some(l => l.includes('while the call was in flight'))).toBe(true)
  })

  it('still makes no call for a holder who was at the cap before the turn', async () => {
    promptModel()
    everythingInserts()
    const ctx = makeExtractionContext({
      seats: [AMY, CHARLIE],
      modelCallsAtOnce: 4,
      limits: { enabled: true, maxPerHour: 5, softStartFraction: 0.7, softFloor: 0.7 },
      recentAdmissions: { amy: 5 },
    })
    const result = await runTurnPasses(ctx, transcript())
    expect(mockExecute).not.toHaveBeenCalled()
    expect(mockAdmit).not.toHaveBeenCalled()
    expect(result.calls).toBe(0)
  })
})

describe('a call that throws', () => {
  it('is thrown at its own place: earlier calls\' memories are admitted, and nothing is left unhandled', async () => {
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    try {
      mockExecute.mockImplementation(async (_sel, _msgs, _user, parse, taskType, _chat, _a, _b, _c, logCharacterId) => {
        if (taskType === 'memory-extraction-self' && logCharacterId === 'bob') throw new Error('socket hang up')
        return { success: true, result: parse(rawAnswer(taskType)) } as never
      })
      everythingInserts()
      const run = runTurnPasses(makeExtractionContext({ seats: [AMY, BOB, CHARLIE], modelCallsAtOnce: 8 }), transcript())
      await expect(run).rejects.toThrow('socket hang up')
      // Amy's SELF call came before Bob's and was admitted; nothing after Bob's was.
      expect(admissions()).toEqual(['amy: promised the sextant', 'amy: will check the tides'])
      await tick()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

describe('two fold passes started together', () => {
  const messages = [
    seatMessage('m1', AMY, 'We sail at dawn, then.', '2026-07-14T09:00:00.000Z'),
    seatMessage('m2', BOB, 'At dawn. I will bring ginger.', '2026-07-14T09:01:00.000Z'),
  ]

  it('overlap their model calls, and the pass told to wait admits nothing until the other has finished', async () => {
    const model = heldModel()
    const order: string[] = []
    mockAdmit.mockImplementation(async (candidate) => {
      order.push(candidate.summary)
      return { action: { kind: 'insert' }, memory: { id: `m-${order.length}` }, novelDetails: [], linkedIds: [], trace: { assessments: [], notes: [] } } as never
    })
    const ctx = makeExtractionContext({ seats: [AMY, BOB], messages, mode: { otherPass: 'fold' }, modelCallsAtOnce: 8 })

    const episode = runFoldPass(ctx, 'episode-fold', { windowMessages: messages })
    const other = runFoldPass(ctx, 'other-fold', { windowMessages: messages, admitAfter: episode })
    await tick()
    // One episode call and one OTHER call per observer, all in flight at once.
    expect(model.started.filter(l => l.startsWith('fold-episode-extraction'))).toHaveLength(1)
    expect(model.started.filter(l => l.startsWith('memory-extraction-other')).length).toBeGreaterThan(0)
    const inFlight = model.started.length

    // The OTHER answers come back first; the episode's last.
    await model.drainNewestFirst()
    await Promise.all([episode, other])
    expect(model.peak()).toBe(inFlight)

    const firstOther = order.indexOf('plans to sail')
    const lastEpisode = order.lastIndexOf('agreed to sail at dawn')
    expect(lastEpisode).toBeGreaterThanOrEqual(0)
    expect(firstOther).toBeGreaterThan(lastEpisode)
  })

  it('defers the waiting pass, leaving its window unread, when the first pass\'s memories reach the cap', async () => {
    promptModel()
    everythingInserts()
    // One insert each from the episode pass puts both holders at their cap of 1.
    const ctx = makeExtractionContext({
      seats: [AMY, BOB],
      messages,
      mode: { otherPass: 'fold' },
      modelCallsAtOnce: 8,
      limits: { enabled: true, maxPerHour: 1, softStartFraction: 1, softFloor: 0.7 },
    })
    const episode = runFoldPass(ctx, 'episode-fold', { windowMessages: messages })
    const other = runFoldPass(ctx, 'other-fold', { windowMessages: messages, admitAfter: episode })
    const [episodeResult, otherResult] = await Promise.all([episode, other])

    expect(episodeResult.createdIds.length).toBeGreaterThan(0)
    expect(otherResult.rateDeferred).toBe(true)
    expect(otherResult.skippedReason).toBe('rate-limited')
    expect(otherResult.admitted).toEqual([])
    // Exactly as when the passes ran one after the other: the cursor has not moved.
    expect((await ctx.cursors.read('other-fold')).afterMessageId ?? null).toBeNull()
    expect((await ctx.cursors.read('episode-fold')).afterMessageId).toBe('m2')
  })
})
