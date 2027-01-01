/**
 * What becomes of an autonomous room that a restore or an import brings in:
 * a copy waits to be started by hand, and a replaced instance keeps its
 * schedules and loses only the run that was under way.
 */

import { settleArrivedRoom } from '@/lib/backup/arrival/room'

const RUN_ID = '5f0c1f6a-3f0b-4a55-9a52-0d8f6c1f2b11'
const room = (more: object = {}) => ({
  title: 'The Night Ferry',
  chatType: 'autonomous' as const,
  scheduleCron: '0 4 * * *',
  scheduleFreshnessWindowMs: 3_600_000,
  scheduleNextRunAt: '2026-05-02T04:00:00.000Z',
  scheduleLastRunAt: '2026-05-01T04:00:00.000Z',
  budgetMaxTurns: 20,
  budgetMaxTokens: 90_000,
  runState: 'running' as const,
  runStateMessage: 'budget:turns',
  currentRunId: RUN_ID,
  runStartedAt: '2026-05-01T04:00:00.000Z',
  runEndedAt: '2026-05-01T05:00:00.000Z',
  runPausedAt: '2026-05-01T04:30:00.000Z',
  runPausedAccumMs: 9_000,
  runTurnsConsumed: 7,
  runTokensConsumed: 4_200,
  runSpendUSD: 0.4,
  runMilestonesAnnounced: 1,
  runDestructiveToolsAllowed: 1,
  runVisibility: 'open' as const,
  ...more,
})

const NO_RUN = {
  currentRunId: null,
  runStartedAt: null,
  runEndedAt: null,
  runPausedAt: null,
  runPausedAccumMs: 0,
  runTurnsConsumed: 0,
  runTokensConsumed: 0,
  runSpendUSD: 0,
  runMilestonesAnnounced: 0,
}

describe('settleArrivedRoom', () => {
  it.each(['idle', 'running', 'paused', 'stopped', 'budgetExhausted', 'error', null, undefined])(
    'stops a copy that was %p, and keeps its schedule and its limits',
    (runState) => {
      const arrived = room({ runState })
      const before = { ...arrived }

      expect(settleArrivedRoom(arrived, 'copy').chat).toEqual({
        ...before, ...NO_RUN, runState: 'stopped', runStateMessage: 'arrival:stopped', scheduleNextRunAt: null,
      })
      expect(arrived).toEqual(before)
    },
  )

  it('ends the run of a room that was running when a replace brings it back', () => {
    const arrived = room()
    expect(settleArrivedRoom(arrived, 'replace').chat).toEqual({
      ...arrived, ...NO_RUN, runState: 'idle', runStateMessage: null,
    })
  })

  it.each(['idle', 'paused', 'stopped', 'budgetExhausted', 'error', null, undefined])(
    'leaves a room that was %p as it was on a replace, and says nothing',
    (runState) => {
      const arrived = room({ runState })
      expect(settleArrivedRoom(arrived, 'replace')).toEqual({ chat: arrived, warning: null })
    },
  )

  it.each(['copy', 'replace'] as const)('does not touch a chat that is no autonomous room (%s)', (way) => {
    const ordinary = room({ chatType: 'salon' })
    const unsaid = room({ chatType: undefined })
    expect(settleArrivedRoom(ordinary, way)).toEqual({ chat: ordinary, warning: null })
    expect(settleArrivedRoom(unsaid, way)).toEqual({ chat: unsaid, warning: null })
  })

  it('names the room in one warning', () => {
    expect(settleArrivedRoom(room(), 'copy').warning).toBe(
      'The autonomous room "The Night Ferry" arrived stopped and will not run until you start it. Its schedule begins again then.',
    )
    expect(settleArrivedRoom(room({ scheduleCron: null }), 'copy').warning).toBe(
      'The autonomous room "The Night Ferry" arrived stopped and will not run until you start it.',
    )
    expect(settleArrivedRoom(room(), 'replace').warning).toBe(
      'The autonomous room "The Night Ferry" was in the middle of a run when the backup was made. That run has ended, and the room is idle. Its schedule is as it was.',
    )
    expect(settleArrivedRoom(room({ scheduleCron: null }), 'replace').warning).toBe(
      'The autonomous room "The Night Ferry" was in the middle of a run when the backup was made. That run has ended, and the room is idle.',
    )
  })
})
