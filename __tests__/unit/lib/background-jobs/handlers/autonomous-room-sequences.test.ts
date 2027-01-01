/**
 * How many turns a room plays, and so how many paid calls it makes, when it is
 * paused and resumed at awkward moments. The turn handler, the room service,
 * the run-start core and the schedule tick are the real ones; the clock, the
 * queue, the rows and the provider are stand-ins. As in the job child, what a
 * turn writes lands when its job ends, and not at all when that fails.
 */

import { handleAutonomousRoomScheduleTick } from '@/lib/background-jobs/handlers/autonomous-room-schedule-tick'
import { handleAutonomousRoomTurn } from '@/lib/background-jobs/handlers/autonomous-room-turn'
import { enqueueAutonomousRoomTurn } from '@/lib/background-jobs/queue-service'
import { timeRemainingMs } from '@/lib/chat/autonomous-room-readout'
import { OPENING_PHASES } from '@/lib/chat/opening/run'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import {
  pauseAutonomousRoom,
  reconcileAutonomousRunsAtStartup,
  reconcileFailedAutonomousTurn,
  resumeAutonomousRoom,
  startAutonomousRoomManually,
  stopAutonomousRoom,
} from '@/lib/services/chat-message/autonomous-room.service'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/orchestrator.service', () => ({ handleSendMessage: jest.fn() }))
jest.mock('@/lib/chat/turn-manager', () => ({
  selectNextSpeaker: () => ({ nextSpeakerId: 'p1', reason: 'next', cycleComplete: false }),
  calculateTurnStateFromHistory: () => ({}),
  loadRoomCharacters: async () => new Map(),
  getActiveCharacterParticipants: () => [],
  resolveCycleOrder: async () => [],
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueAutonomousRoomTurn: jest.fn() }))
jest.mock('@/lib/chat/context-summary', () => ({ checkAndGenerateSummaryIfNeeded: jest.fn() }))
// A dollar for a thousand tokens.
jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateRunSpendUSD: async (rows: Array<{ promptTokens: number }>) => ({
    spendUSD: rows.reduce((sum, row) => sum + row.promptTokens, 0) / 1000, unpricedModels: [],
  }),
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ROOM = 'room-1'
const TOKENS = 100
const time = (clock: string, day = 1) => Date.parse(`2026-05-0${day}T${clock}:00.000Z`)

interface QueuedTurn { id: string; createdAt: string; startedAt: string | null; payload: { chatId: string; runId: string } }

let room: Record<string, unknown>
let queue: QueuedTurn[]
let working: QueuedTurn | null
let batch: Array<() => void> | null
let calls: Array<{ at: number; runId: unknown }>
let notices: string[]
/** The words of each notice. */
let said: string[]
let messageIds: Set<string>
/** Turn jobs that were given up. */
let dead: QueuedTurn[]
let turnMs: number
/** What happens in the middle of the turn with this number, counted from 1. */
let during: Record<number, () => unknown>
/** What happens while the use of that turn is summed. */
let duringSums: Record<number, () => unknown>
let nextTick: number
let repos: FakeRepositories

const write = (act: () => void) => { if (batch) batch.push(act); else act() }
const used = (rows: typeof calls) => ({ totalTokens: rows.length * TOKENS, promptTokens: rows.length * TOKENS })

function set(overrides: Record<string, unknown>, { at = time('09:00'), minutes = 1, daily = null as number | null } = {}) {
  jest.setSystemTime(at)
  turnMs = minutes * MINUTE
  nextTick = at
  dailyBudget(daily)
  Object.assign(room, overrides)
}
function dailyBudget(dailyTokenBudget: number | null) {
  const defaults = defaultInstanceSettings()
  jest.mocked(getInstanceSettings).mockResolvedValue({
    ...defaults, cheapLLMSettings: undefined,
    autonomousRoomSettings: { ...defaults.autonomousRoomSettings, dailyTokenBudget },
  } as never)
}

/** One turn job, from its claim to its end. `lost`: its writes cannot be saved. */
async function work(lost = false): Promise<void> {
  const job = queue.shift()!
  working = { ...job, startedAt: new Date().toISOString() }
  const writes: Array<() => void> = (batch = [])
  await handleAutonomousRoomTurn({ id: job.id, payload: job.payload } as never)
  batch = null
  working = null
  if (lost) await reconcileFailedAutonomousTurn(job.payload, 'constraint failed')
  else for (const act of writes) act()
}

/** Let the queue and the scheduler, which looks once a minute, run until `until`. */
async function run(until: number): Promise<void> {
  while (Date.now() < until && calls.length < 250) {
    while (nextTick <= Date.now()) {
      nextTick += MINUTE
      await handleAutonomousRoomScheduleTick({} as never)
    }
    if (queue.length > 0) await work()
    else jest.setSystemTime(nextTick)
  }
}
const start = () => startAutonomousRoomManually(ROOM, 'u1')
const pause = () => outside(() => pauseAutonomousRoom(ROOM))
const resume = () => resumeAutonomousRoom(ROOM, 'u1')
/** What the operator does goes to the server, not into the turn's batch. */
async function outside<T>(act: () => Promise<T>): Promise<T> {
  const held = batch
  batch = null
  try { return await act() } finally { batch = held }
}
const later = (ms: number) => { jest.setSystemTime(Date.now() + ms); nextTick = Date.now() }

beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'],
  })
  queue = []; calls = []; notices = []; said = []; messageIds = new Set(); dead = []; during = {}; duringSums = {}; batch = null; working = null
  room = {
    id: ROOM, chatType: 'autonomous', runState: 'idle', currentRunId: null, participants: [],
    runMilestonesAnnounced: 0, scheduleCron: null, scheduleNextRunAt: null,
  }
  let jobs = 0
  jest.mocked(enqueueAutonomousRoomTurn).mockImplementation(async (payload) => {
    const job = { id: `job-${++jobs}`, createdAt: new Date().toISOString(), startedAt: null, payload }
    write(() => { if (!queue.some((waiting) => waiting.payload.runId === payload.runId)) queue.push(job) })
    return job.id
  })
  jest.mocked(handleSendMessage).mockImplementation(async () => {
    const turn = calls.length + 1
    jest.setSystemTime(Date.now() + turnMs / 2)
    await during[turn]?.()
    jest.setSystemTime(Date.now() + turnMs / 2)
    calls.push({ at: Date.now(), runId: working!.payload.runId })
    write(() => { room.lastMessageAt = new Date(calls[turn - 1].at).toISOString() })
    return new ReadableStream({ start: (controller) => controller.close() }) as never
  })
  repos = useFakeRepositories({
    chats: {
      getOpeningState: async () => ({ state: 'done', phase: null, plan: null }) as never,
      findById: async () => ({ ...room }) as never,
      findAll: async () => [{ ...room, updatedAt: new Date().toISOString() }] as never,
      getMessages: async () => [],
      findMessage: async (_chat, id) => (messageIds.has(id) ? { id } : null) as never,
      update: async (_id, patch) => { write(() => Object.assign(room, patch)); return { ...room } as never },
      addMessage: async (_id, message) => {
        const notice = `${String((message as { systemKind?: string }).systemKind).replace('autonomous-room-', '')}@${calls.length}`
        write(() => { notices.push(notice); said.push(message.type === 'message' ? message.content : ''); messageIds.add(message.id) })
        return message
      },
    },
    connections: { findAll: async () => [] },
    disguiseTimeline: { findByChatId: async () => [] },
    characters: { findByIds: async () => [] },
    backgroundJobs: {
      findPendingForChat: async () => [...queue, ...(working ? [working] : [])] as never,
      findAbsorbers: async (_type, statuses) => [
        ...queue, ...(working ? [working] : []), ...(statuses.includes('DEAD') ? dead : []),
      ].map((job) => ({ ...job, type: 'AUTONOMOUS_ROOM_TURN' })) as never,
    },
    llmLogs: {
      updateRunIdForChat: async (_chat, from, to) => {
        for (const call of calls) if (call.runId === from) call.runId = to
        return 0
      },
      getTotalTokenUsageForRun: async (runId) => {
        const turn = calls.length
        const act = batch && working ? duringSums[turn] : undefined
        if (act) { delete duringSums[turn]; await act() }
        return used(calls.filter((call) => call.runId === runId)) as never
      },
      getUsageByModelForRun: async (runId) => [used(calls.filter((call) => call.runId === runId))] as never,
      getAutonomousTokenUsageSince: async (since) => used(calls.filter((call) => call.at >= Date.parse(since))) as never,
    },
  })
})
afterEach(() => jest.useRealTimers())

describe('a Pause during the turn that crosses a mark', () => {
  it.each([
    ['turns', { budgetMaxTurns: 10 }, null, 'end@10'],
    ['tokens', { budgetMaxTokens: 1000 }, null, 'end@10'],
    ['spend', { budgetEstimatedSpendCapUSD: 1 }, null, 'end@10'],
    ['the daily budget', {}, 1000, 'paused@10'],
    ['time', { budgetMaxWallClockMs: 10 * MINUTE }, null, 'end@10'],
  ])('plays the ten turns that %s allow, with both notices, wherever it falls in turn 9', async (_limit, limits, daily, end) => {
    for (const moment of ['during', 'sums'] as const) {
      calls = []; notices = []
      set({ ...limits, runState: 'idle' }, { daily })
      ;(moment === 'during' ? during : duringSums)[9] = pause
      await start()
      await run(time('09:30'))
      expect(room.runState).toBe('paused')
      expect(calls).toHaveLength(9)
      await resume()
      await run(time('10:00'))
      expect([moment, calls.length, notices]).toEqual([moment, 10, ['start@0', 'halfway@5', 'nearing-end@9', end]])
    }
  })

  it('posts the halfway notice of a short run', async () => {
    set({ budgetMaxTurns: 3 })
    during[2] = pause
    await start()
    await run(time('09:30'))
    await resume()
    await run(time('10:00'))
    expect([calls.length, notices]).toEqual([4, ['start@0', 'halfway@2', 'grace@3', 'end@4']])
  })

  it('posts nothing in a room that is stopped', async () => {
    set({ budgetMaxTurns: 10 })
    during[9] = () => outside(() => stopAutonomousRoom(ROOM))
    await start()
    await run(time('09:30'))
    expect([room.runState, calls.length, notices]).toEqual(['stopped', 9, ['start@0', 'halfway@5']])
  })
})

describe('a limit reached in the turn that is paused', () => {
  it.each([
    ['turns', { budgetMaxTurns: 10 }],
    ['tokens', { budgetMaxTokens: 1000 }],
    ['spend', { budgetEstimatedSpendCapUSD: 1 }],
    ['time', { budgetMaxWallClockMs: 10 * MINUTE }],
  ])('ends the run on Resume, with no further turn (%s)', async (_limit, limits) => {
    set(limits)
    during[10] = pause
    await start()
    await run(time('09:30'))
    expect([room.runState, calls.length]).toEqual(['paused', 10])
    await resume()
    await run(time('10:00'))
    expect([room.runState, calls.length]).toEqual(['budgetExhausted', 10])
  })
})

describe('the schedule and a run', () => {
  const hourly = { scheduleCron: '0 * * * *', budgetMaxTurns: 10 }

  it.each([
    ['the turn that reaches the limit', 10, 6.6],
    ['an earlier turn', 9, 7.5],
  ])('begins no run over one paused in %s, when a slot came due during the run', async (_which, turn, minutes) => {
    set({ ...hourly, scheduleNextRunAt: new Date(time('09:00')).toISOString() }, { minutes })
    during[turn] = pause
    await run(time('11:00'))
    expect([room.runState, calls.length, room.scheduleNextRunAt]).toEqual(['paused', turn, '2026-05-01T11:00:00.000Z'])
    await run(time('11:30'))
    expect(calls.length).toBeGreaterThan(turn)
  })

  it('begins the run of a slot that comes due after the Pause', async () => {
    set({ ...hourly, scheduleNextRunAt: new Date(time('09:00')).toISOString() })
    during[5] = pause
    await run(time('10:00'))
    expect(calls).toHaveLength(5)
    await run(time('10:59'))
    expect([calls.length, room.runState]).toEqual([15, 'budgetExhausted'])
  })

  it('uses up the coming slot with a manual start, also when the run ends before it', async () => {
    set({ ...hourly, scheduleNextRunAt: new Date(time('10:00')).toISOString() })
    await start()
    await run(time('11:00'))
    expect([calls.length, room.scheduleNextRunAt]).toEqual([10, '2026-05-01T11:00:00.000Z'])
    await run(time('11:59'))
    expect(calls).toHaveLength(20)
  })
})

describe('paused time is left out of the time limit once', () => {
  it.each([
    ['the daily budget', 'a turn that could not be saved'],
    ['the daily budget', 'a restart'],
    ['a Pause by hand', 'a turn that could not be saved'],
    ['a Pause by hand', 'a restart'],
    ['the daily budget', 'a restart whose dispatcher started first'],
    ['a Pause by hand', 'a restart whose dispatcher started first'],
  ])('after %s, 15 hours, Resume, and %s', async (cause, interruption) => {
    const byDay = cause === 'the daily budget'
    set({ budgetMaxWallClockMs: HOUR }, { at: time('12:00'), minutes: 5, daily: byDay ? 300 : null })
    if (!byDay) during[3] = pause
    await start()
    await run(time('13:00'))
    expect(room.runState).toBe('paused')
    const before = calls.length

    jest.setSystemTime(time('04:00', 2)); nextTick = Date.now()
    dailyBudget(null)
    await resume()
    const restart = interruption !== 'a turn that could not be saved'
    if (restart) {
      // Claimed, and two minutes into its turn when Quilltap goes down for an hour.
      later(MINUTE)
      working = { ...queue.shift()!, startedAt: new Date().toISOString() }
      later(HOUR)
      if (interruption !== 'a restart') { dead.push(working); working = null }
      await reconcileAutonomousRunsAtStartup()
      working = null
    } else {
      await work(true)
    }
    expect(room.runState).toBe('paused')
    await resume()
    await run(time('12:00', 3))

    const hours = Math.round(Number(room.runPausedAccumMs) / HOUR)
    expect([room.runState, hours]).toEqual(['budgetExhausted', restart ? 17 : 16])
    // Twelve five-minute turns are an hour. A minute lost to the restart ends the last one late.
    expect([before, calls.length]).toEqual([byDay ? 4 : 3, 12])
  })

  it('takes a waiting job that was queued before the Resume by when it was claimed', async () => {
    set({ budgetMaxWallClockMs: HOUR, lastMessageAt: '2026-05-01T09:00:00.000Z' }, { at: time('20:00') })
    Object.assign(room, {
      runState: 'running', currentRunId: 'run-A', runStartedAt: '2026-05-01T08:50:00.000Z', runPausedAccumMs: 11 * HOUR,
    })
    working = { id: 'j', createdAt: '2026-05-01T09:00:00.000Z', startedAt: '2026-05-01T20:00:00.000Z', payload: { chatId: ROOM, runId: 'run-A' } }
    // A job given up in another run of the room says nothing of this one.
    dead = [{ id: 'k', createdAt: '2026-05-01T20:30:00.000Z', startedAt: '2026-05-01T20:30:00.000Z', payload: { chatId: ROOM, runId: 'run-0' } }]
    later(HOUR)
    await reconcileAutonomousRunsAtStartup()
    expect(room).toMatchObject({ runState: 'paused', runPausedAt: '2026-05-01T20:00:00.000Z' })
  })

  it('leaves out a pause for the day that an older version wrote without a stamp', async () => {
    set({ budgetMaxWallClockMs: HOUR }, { at: time('04:00', 2), minutes: 5 })
    Object.assign(room, {
      runState: 'paused', runStateMessage: 'budget:tokens_user_daily', currentRunId: 'run-A',
      runStartedAt: new Date(time('12:00')).toISOString(), runEndedAt: new Date(time('12:20')).toISOString(), runPausedAt: null,
    })
    await resume()
    await run(time('12:00', 2))
    // Twenty of the sixty minutes were used.
    expect([room.runState, calls.length]).toEqual(['budgetExhausted', 8])
  })
})

describe('the one last turn is given once', () => {
  it('pauses again at once when it is resumed on the same day', async () => {
    set({}, { daily: 300 })
    await start()
    await run(time('09:30'))
    expect([room.runState, calls.length]).toEqual(['paused', 4])
    for (const clock of ['10:00', '11:00', '12:00']) {
      await expect(resume()).resolves.toMatchObject({ ok: false, reason: 'daily_budget_spent' })
      await run(time(clock))
      expect([room.runState, room.runStateMessage, calls.length]).toEqual(['paused', 'budget:tokens_user_daily', 4])
    }
    // The next day it goes on.
    jest.setSystemTime(time('09:00', 2)); nextTick = Date.now()
    await resume()
    await run(time('09:30', 2))
    expect(calls.length).toBeGreaterThan(4)
  })

  /** The sums fail after the turn with this number, and only there. */
  const sumsFailAfter = (turn: number, also?: () => unknown) => {
    const answer = repos.mocks.llmLogs.getAutonomousTokenUsageSince.getMockImplementation()!
    during[turn] = async () => { await also?.(); repos.failReads('llmLogs', 'getAutonomousTokenUsageSince') }
    return () => repos.mocks.llmLogs.getAutonomousTokenUsageSince.mockImplementation(answer)
  }

  it.each([
    ['the count after it fails', undefined, 'budget:usage_unreadable'],
    ['it is paused by hand and the count after it fails', pause, 'manual:paused'],
  ])('also when %s', async (_what, also, reason) => {
    set({}, { daily: 300 })
    const mend = sumsFailAfter(4, also)
    await start()
    await run(time('09:30'))
    expect([room.runState, room.runStateMessage, calls.length]).toEqual(['paused', reason, 4])
    // The bit, and not only the budget, holds it: with a limit of its own the run ends on Resume.
    mend()
    dailyBudget(null)
    room.budgetMaxTokens = 300
    await resume()
    await run(time('10:00'))
    expect([room.runState, room.runStateMessage, calls.length]).toEqual(['budgetExhausted', 'budget:tokens_room', 4])
  })

  it('does not count a turn as the last one when the limit was raised during it', async () => {
    set({ budgetMaxTurns: 3 })
    during[4] = async () => { room.budgetMaxTurns = 20; await pause() }
    await start()
    await run(time('09:30'))
    expect([room.runState, calls.length, Number(room.runMilestonesAnnounced) & 8]).toEqual(['paused', 4, 0])
  })
})

describe('manual starts before a slot', () => {
  const nextSlot = async (starts: number, how: 'stopped' | 'self-ended', schedule: Record<string, unknown>, at: number) => {
    set({ ...schedule, budgetMaxTurns: 2, runState: 'idle' }, { at })
    for (let i = 0; i < starts; i++) {
      await expect(start()).resolves.toMatchObject({ ok: true })
      if (how === 'stopped') {
        await stopAutonomousRoom(ROOM)
        later(MINUTE)
      } else {
        await run(Date.now() + 8 * MINUTE)
        expect(room.runState).toBe('budgetExhausted')
      }
      queue = []
    }
    return room.scheduleNextRunAt
  }

  it.each([1, 2, 4, 6].flatMap((n) => (['stopped', 'self-ended'] as const).map((how) => [n, how] as const)))(
    '%d of them (%s) use up that one slot', async (starts, how) => {
      const hourly = { scheduleCron: '0 * * * *', scheduleNextRunAt: '2026-05-01T09:00:00.000Z' }
      await expect(nextSlot(starts, how, hourly, time('08:05'))).resolves.toBe('2026-05-01T10:00:00.000Z')
    })

  it('skip one night of a daily schedule, also with a window of two days', async () => {
    const nightly = { scheduleCron: '0 4 * * *', scheduleNextRunAt: '2026-05-02T04:00:00.000Z', scheduleFreshnessWindowMs: 48 * HOUR }
    await expect(nextSlot(2, 'stopped', nightly, time('20:00'))).resolves.toBe('2026-05-03T04:00:00.000Z')
  })

  it.each([
    ['inside the window', 9 * HOUR, '2026-05-03T04:00:00.000Z'],
    ['outside the window', 7 * HOUR, '2026-05-02T04:00:00.000Z'],
  ])('one start %s of eight hours before the slot', async (_side, window, expected) => {
    const nightly = { scheduleCron: '0 4 * * *', scheduleNextRunAt: '2026-05-02T04:00:00.000Z', scheduleFreshnessWindowMs: window }
    await expect(nextSlot(1, 'stopped', nightly, time('20:00'))).resolves.toBe(expected)
  })
})

describe('a run that is not in progress while the daily budget is spent', () => {
  const hourly = { scheduleCron: '0 * * * *', scheduleNextRunAt: new Date(time('09:00')).toISOString() }
  /** The other rooms use the day's budget up. */
  const othersSpend = (turns: number) => {
    for (let i = 0; i < turns; i++) calls.push({ at: Date.now(), runId: 'another-room' })
  }

  it.each([[3, 4], [10, 10]])('plays no turn in the seven slots of a day, with a budget for %d turns', async (turns, played) => {
    set(hourly, { daily: turns * TOKENS })
    await run(time('15:59'))
    expect([calls.length, room.runState, room.scheduleNextRunAt]).toEqual([played, 'paused', '2026-05-01T16:00:00.000Z'])
    // The pause told the room already.
    expect(notices.filter((notice) => /^(paused|not-begun|start)/.test(notice))).toEqual(['start@0', `paused@${played}`])
    // The budget is there again the next day.
    await run(time('00:30', 2))
    expect(calls.length).toBeGreaterThan(played)
  })

  it('tells a room once a day that its runs do not begin', async () => {
    set(hourly, { daily: 300 })
    othersSpend(3)
    await run(time('15:59'))
    expect([calls.length, room.runState, room.scheduleNextRunAt]).toEqual([3, 'idle', '2026-05-01T16:00:00.000Z'])
    expect(notices).toEqual(['not-begun@3'])
    jest.setSystemTime(time('09:00', 2)); nextTick = Date.now()
    othersSpend(3)
    await run(time('12:00', 2))
    expect(notices).toEqual(['not-begun@3', 'not-begun@6'])
    expect(said[0]).toContain('The next appointed hour after midnight stands')
  })

  it('begins none for a slot that is caught up after a start-up, and leaves a paused run as it is', async () => {
    set(hourly, { daily: 300, at: time('09:40') })
    Object.assign(room, { runState: 'paused', runStateMessage: 'restart:interrupted', currentRunId: 'run-A', runTurnsConsumed: 7 })
    othersSpend(3)
    await run(time('09:45'))
    expect(calls).toHaveLength(3)
    expect(room).toMatchObject({
      runState: 'paused', runStateMessage: 'restart:interrupted', currentRunId: 'run-A', runTurnsConsumed: 7,
      scheduleNextRunAt: '2026-05-01T10:00:00.000Z',
    })
  })

  it.each([
    ['Resume', resume, { runState: 'paused', runStateMessage: 'manual:paused', currentRunId: 'run-A', runPausedAt: '2026-05-01T08:00:00.000Z' }],
    ['Start', start, { runState: 'stopped', currentRunId: 'run-A' }],
  ])('plays nothing on %s, and says why', async (_what, act, state) => {
    set({ ...state, ...hourly, scheduleNextRunAt: '2026-05-01T20:00:00.000Z' }, { daily: 300 })
    othersSpend(3)
    const before = { ...room }
    await expect(act()).resolves.toMatchObject({ ok: false, reason: 'daily_budget_spent', message: expect.stringContaining('token budget') })
    await run(time('10:00'))
    expect([calls.length, notices]).toEqual([3, []])
    expect(room).toEqual(before)
  })

  it('tells a new room without a schedule why it does not start by itself', async () => {
    set({}, { daily: 300 })
    othersSpend(3)
    const phase = OPENING_PHASES.find((candidate) => candidate.key === 'autonomous-start')!
    await phase.run({ chat: room, userId: 'u1', trigger: 'open' } as never)
    expect([calls.length, room.runState, notices]).toEqual([3, 'idle', ['not-begun@3']])
    // No hour is promised to a room that has none.
    expect(said[0]).not.toContain('next appointed hour')
    expect(said[0]).toContain('start it yourself once midnight has struck')
  })

  it('leaves it to the check before the turn when the day cannot be counted', async () => {
    set(hourly, { daily: 300 })
    repos.failReads('llmLogs', 'getAutonomousTokenUsageSince')
    await run(time('09:10'))
    expect([calls.length, room.runState, room.runStateMessage]).toEqual([0, 'paused', 'budget:usage_unreadable'])
  })
})

describe('the time a card shows for a run that is over', () => {
  const shown = () => Math.round((HOUR - timeRemainingMs(room as never, Date.now())) / MINUTE)
  /** Going since 09:00, with the stamp of a pause at 09:13 left on the row. */
  const goingOn = (limits: Record<string, unknown> = {}) => set({
    runState: 'running', currentRunId: 'run-A', runStartedAt: new Date(time('09:00')).toISOString(),
    runPausedAt: new Date(time('09:13')).toISOString(), budgetMaxWallClockMs: HOUR, ...limits,
  }, { at: time('09:42') })
  const turn = async () => { await enqueueAutonomousRoomTurn({ chatId: ROOM, runId: 'run-A' }); await work() }

  it('goes up to its Stop', async () => {
    goingOn()
    later(MINUTE)
    await stopAutonomousRoom(ROOM)
    later(HOUR)
    expect([room.runState, shown()]).toEqual(['stopped', 43])
  })

  it('goes up to the turn that failed', async () => {
    goingOn()
    jest.mocked(handleSendMessage).mockImplementationOnce(async () => { throw new Error('network') })
    later(MINUTE)
    await turn()
    later(HOUR)
    expect([room.runState, shown()]).toEqual(['error', 43])
  })

  it('goes up to the turn that reached the limit', async () => {
    goingOn({ budgetMaxTurns: 1, runMilestonesAnnounced: 2 })
    await turn()
    later(HOUR)
    expect([room.runState, shown()]).toEqual(['budgetExhausted', 43])
  })

  it('goes up to the Pause when a paused room is stopped', async () => {
    goingOn({ runState: 'paused' })
    await stopAutonomousRoom(ROOM)
    expect([room.runState, shown()]).toEqual(['stopped', 13])
  })
})

describe('an end from before the run began', () => {
  it('is not taken for the start of a pause', async () => {
    set({ budgetMaxWallClockMs: HOUR }, { at: time('12:10') })
    Object.assign(room, {
      runState: 'paused', currentRunId: 'run-A', runPausedAt: null,
      runStartedAt: new Date(time('12:00')).toISOString(), runEndedAt: new Date(time('02:00')).toISOString(),
    })
    await resume()
    expect(room.runPausedAccumMs).toBe(0)
  })
})
