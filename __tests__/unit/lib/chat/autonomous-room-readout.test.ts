/**
 * What an autonomous room's badge and Settings row read: the abbreviated label,
 * the one budget readout, the tooltip, the run button, and the spent line.
 */

import type { AutonomousRoomRow } from '@/lib/api/contract/responses/system'
import {
  abbreviate,
  badgeClass,
  buildLabel,
  buildTooltip,
  formatTime,
  formatTimestamp,
  formatTokens,
  primaryRoomVerb,
  ROOM_VERB_LABEL,
  selectBudgetReadout,
  summarizeBudget,
  timeRemainingMs,
  trimZero,
} from '@/lib/chat/autonomous-room-readout'

const T0 = '2026-03-01T12:00:00.000Z'
const t0 = Date.parse(T0)
const MIN = 60_000

function room(over: Partial<AutonomousRoomRow> = {}): AutonomousRoomRow {
  return {
    id: 'r1',
    title: 'Night Watch Talk',
    projectId: null,
    projectName: null,
    participants: [],
    runState: 'idle',
    runStateMessage: null,
    currentRunId: null,
    runStartedAt: null,
    runEndedAt: null,
    runPausedAt: null,
    runPausedAccumMs: 0,
    runTurnsConsumed: 0,
    runTokensConsumed: 0,
    runSpendUSD: 0,
    scheduleCron: null,
    scheduleNextRunAt: null,
    scheduleLastRunAt: null,
    scheduleFreshnessWindowMs: null,
    budgetMaxTurns: null,
    budgetMaxTokens: null,
    budgetMaxWallClockMs: null,
    budgetEstimatedSpendCapUSD: null,
    runDestructiveToolsAllowed: 0,
    runVisibility: null,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  }
}

describe('short forms', () => {
  it('abbreviates to initials and drops a trailing .0', () => {
    expect(abbreviate('  Night   Watch Talk ')).toBe('NWT')
    expect(abbreviate('')).toBe('')
    expect(trimZero('2.0')).toBe('2')
    expect(trimZero('2.5')).toBe('2.5')
  })

  it.each([
    [-5, '0'],
    [999.9, '999'],
    [1023, '1023'],
    [1024, '1K'],
    [1536, '1.5K'],
    [10 * 1024 + 600, '11K'],
    [1024 ** 2, '1M'],
    [2.5 * 1024 ** 2, '2.5M'],
    [10.6 * 1024 ** 2, '11M'],
    [1024 ** 2 - 1, '1M'],
    [1024 ** 3 - 1, '1B'],
    [1023 * 1024, '1023K'],
    [1024 ** 3, '1B'],
    [2000 * 1024 ** 3, '2000B'],
    [1.5 * 1024 ** 3, '1.5B'],
    [12.4 * 1024 ** 3, '12B'],
  ])('writes %d tokens as %s', (n, words) => {
    expect(formatTokens(n)).toBe(words)
  })

  it('writes a time as minutes and padded seconds, never negative', () => {
    expect(formatTime(65_900)).toBe('1:05')
    expect(formatTime(90 * MIN)).toBe('90:00')
    expect(formatTime(-1000)).toBe('0:00')
  })
})

describe('timeRemainingMs', () => {
  const base = { budgetMaxWallClockMs: 10 * MIN, runStartedAt: T0 }

  it('is nothing without a time budget and whole before a readable start', () => {
    expect(timeRemainingMs(room(), t0)).toBe(0)
    expect(timeRemainingMs(room({ budgetMaxWallClockMs: 10 * MIN }), t0)).toBe(10 * MIN)
    expect(timeRemainingMs(room({ ...base, runStartedAt: 'soon' }), t0)).toBe(10 * MIN)
  })

  it('counts down while running, leaving out paused time', () => {
    const running = room({ ...base, runState: 'running', runEndedAt: T0 })
    expect(timeRemainingMs(running, t0 + 3 * MIN)).toBe(7 * MIN)
    expect(timeRemainingMs({ ...running, runPausedAccumMs: 2 * MIN }, t0 + 3 * MIN)).toBe(9 * MIN)
  })

  it('stops at the end of a finished run', () => {
    const ended = room({ ...base, runState: 'stopped', runEndedAt: new Date(t0 + 4 * MIN).toISOString() })
    expect(timeRemainingMs(ended, t0 + 60 * MIN)).toBe(6 * MIN)
  })

  it('stands still while paused, and stays there if the room is stopped before it resumes', () => {
    const paused = room({ ...base, runState: 'paused', runPausedAt: new Date(t0 + 3 * MIN).toISOString(), runPausedAccumMs: MIN })
    expect(timeRemainingMs(paused, t0 + 5 * MIN)).toBe(8 * MIN)
    expect(timeRemainingMs(paused, t0 + 60 * MIN)).toBe(8 * MIN)
    const stopped = room({ ...paused, runState: 'stopped', runEndedAt: new Date(t0 + 50 * MIN).toISOString() })
    expect(timeRemainingMs(stopped, t0 + 60 * MIN)).toBe(8 * MIN)
  })

  it('falls back to the clock when the end is missing or unreadable', () => {
    expect(timeRemainingMs(room({ ...base, runState: 'stopped' }), t0 + MIN)).toBe(9 * MIN)
    expect(timeRemainingMs(room({ ...base, runState: 'stopped', runEndedAt: 'later' }), t0 + MIN)).toBe(9 * MIN)
  })

  it('stays between nothing and the whole budget', () => {
    expect(timeRemainingMs(room({ ...base, runState: 'running' }), t0 + 60 * MIN)).toBe(0)
    expect(timeRemainingMs(room({ ...base, runState: 'running' }), t0 - MIN)).toBe(10 * MIN)
  })
})

describe('selectBudgetReadout', () => {
  it('reads tokens first, as what remains', () => {
    const r = room({ budgetMaxTokens: 4096, runTokensConsumed: 1024, budgetMaxTurns: 5, budgetMaxWallClockMs: MIN })
    expect(selectBudgetReadout(r, t0)).toEqual({ kind: 'tokens', label: '3K', used: 1024, total: 4096 })
    expect(selectBudgetReadout({ ...r, runTokensConsumed: 9000 }, t0)).toMatchObject({ label: '0' })
  })

  it('then messages', () => {
    const r = room({ budgetMaxTurns: 5, runTurnsConsumed: 2, budgetMaxWallClockMs: MIN })
    expect(selectBudgetReadout(r, t0)).toEqual({ kind: 'messages', label: '3', used: 2, total: 5 })
    expect(selectBudgetReadout({ ...r, runTurnsConsumed: 8 }, t0)).toMatchObject({ label: '0' })
  })

  it('then time, and otherwise nothing', () => {
    const r = room({ budgetMaxWallClockMs: 10 * MIN, runStartedAt: T0, runState: 'running' })
    expect(selectBudgetReadout(r, t0 + 4 * MIN)).toEqual({ kind: 'time', label: '6:00', usedMs: 4 * MIN, totalMs: 10 * MIN })
    expect(selectBudgetReadout(room(), t0)).toBeNull()
  })
})

describe('label and tooltip', () => {
  it('prefixes the project’s initials', () => {
    expect(buildLabel(room())).toBe('NWT')
    expect(buildLabel(room({ projectName: 'Harbour Lights' }))).toBe('HL:NWT')
    expect(buildLabel(room({ projectName: '  ' }))).toBe('NWT')
    expect(buildLabel(room({ title: '' }))).toBe('u')
    expect(buildLabel(room({ title: '  ' }))).toBe('?')
    expect(buildLabel(room({ title: '  ', projectName: 'Harbour Lights' }))).toBe('HL:?')
  })

  it('names project, room, limit and status', () => {
    expect(buildTooltip(room(), null)).toBe('(no project)\nNight Watch Talk\nno budget set\nstatus: idle')
    expect(buildTooltip(room({ title: '', runState: null, projectName: 'Harbour Lights' }), null)).toBe(
      'Harbour Lights\n(untitled autonomous room)\nno budget set\nstatus: idle',
    )
  })

  it('words each kind of limit', () => {
    const line = (readout: Parameters<typeof buildTooltip>[1]) => buildTooltip(room({ runState: 'running' }), readout).split('\n')[2]
    expect(line({ kind: 'tokens', label: '', used: 1500, total: 20000 })).toBe(
      `tokens: ${(1500).toLocaleString()}/${(20000).toLocaleString()}`,
    )
    expect(line({ kind: 'messages', label: '', used: 2, total: 5 })).toBe('messages: 2/5')
    expect(line({ kind: 'time', label: '', usedMs: 4 * MIN, totalMs: 10 * MIN })).toBe('time: 4:00/10:00')
  })
})

describe('the run controls', () => {
  it.each([
    ['running', 'pause'],
    ['paused', 'resume'],
    ['idle', 'start'],
    ['stopped', 'start'],
    ['budgetExhausted', 'start'],
    ['error', null],
    [null, 'start'],
    [undefined, 'start'],
  ] as const)('offers %s the verb %s', (state, verb) => {
    expect(primaryRoomVerb(state)).toBe(verb)
  })

  it('labels the verbs', () => {
    expect(Object.entries(ROOM_VERB_LABEL).map(([v, l]) => `${v}:${l}`).sort()).toEqual([
      'pause:Pause',
      'resume:Resume',
      'start:Start',
      'stop:Stop',
    ])
  })

  it.each([
    ['running', 'qt-badge-autonomous-running'],
    ['idle', 'qt-badge-autonomous-idle'],
    ['paused', 'qt-badge-autonomous-paused'],
    ['stopped', 'qt-badge-autonomous-stopped'],
    ['budgetExhausted', 'qt-badge-autonomous-budget'],
    ['error', 'qt-badge-autonomous-error'],
    [null, 'qt-badge-autonomous-stopped'],
  ] as const)('badges %s', (state, cls) => {
    expect(badgeClass(state)).toBe(cls)
  })

  it('writes a run’s time, or a dash', () => {
    expect(formatTimestamp(null)).toBe('—')
    expect(formatTimestamp(T0)).toBe(new Date(T0).toLocaleString())
    expect(formatTimestamp('soon')).toBe('soon')
  })
})

describe('summarizeBudget', () => {
  afterEach(() => jest.useRealTimers())

  it('reads what is spent with no budgets', () => {
    expect(summarizeBudget(room({ runTurnsConsumed: 3, runTokensConsumed: 12 }))).toBe('3 turns · 12 tokens')
  })

  it('reads each budget beside what is spent', () => {
    const r = room({
      runTurnsConsumed: 3,
      budgetMaxTurns: 10,
      runTokensConsumed: 1200,
      budgetMaxTokens: 50000,
      budgetMaxWallClockMs: 30 * MIN,
      runStartedAt: T0,
      runEndedAt: new Date(t0 + 12 * MIN).toISOString(),
      runPausedAccumMs: 2 * MIN,
      budgetEstimatedSpendCapUSD: 2,
      runSpendUSD: 0.5,
    })
    expect(summarizeBudget(r)).toBe(
      `3/10 turns · ${(1200).toLocaleString()}/${(50000).toLocaleString()} tokens · 10/30 min · $0.50/$2.00 est.`,
    )
  })

  it('stands still while paused, and shows no time for a start it cannot read', () => {
    jest.useFakeTimers({ now: t0 + 25 * MIN })
    const paused = room({ budgetMaxWallClockMs: 30 * MIN, runStartedAt: T0, runState: 'paused', runPausedAt: new Date(t0 + 5 * MIN).toISOString() })
    expect(summarizeBudget(paused)).toContain('5/30 min')
    expect(summarizeBudget({ ...paused, runStartedAt: 'soon' })).not.toContain('min')
  })

  it('counts an unended run to now, and shows no time before it starts', () => {
    jest.useFakeTimers({ now: t0 + 5 * MIN })
    expect(summarizeBudget(room({ budgetMaxWallClockMs: 30 * MIN, runStartedAt: T0 }))).toContain('5/30 min')
    expect(summarizeBudget(room({ budgetMaxWallClockMs: 30 * MIN }))).not.toContain('min')
  })
})
