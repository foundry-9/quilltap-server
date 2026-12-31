/**
 * An autonomous room becomes an ordinary chat when the operator takes a
 * character in it (#671): the run is stopped, its queued turns cancelled, and
 * the chats repository's one door sets `chatType: 'salon'` with every field of
 * the autonomous block back to what a new ordinary chat has.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueAutonomousRoomTurn: jest.fn(),
  getPendingJobsForChat: jest.fn(),
  cancelJob: jest.fn(async () => true),
}))
jest.mock('@/lib/background-jobs/handlers/autonomous-run-start', () => ({ beginAutonomousRun: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn() }))

import { convertAutonomousRoomForOperator } from '@/lib/services/chat-message/autonomous-room.service'
import { getRepositories } from '@/lib/repositories/factory'
import { cancelJob, getPendingJobsForChat } from '@/lib/background-jobs/queue-service'
import { ChatsRepository } from '@/lib/database/repositories/chats.repository'

const CHAT = 'chat-1'

function reposFor(chat: Record<string, unknown> | null) {
  const repos = {
    chats: {
      findById: jest.fn(async () => chat),
      update: jest.fn(async (_id: string, data: Record<string, unknown>) => ({ ...chat, ...data })),
      convertAutonomousRoomToSalon: jest.fn(async () => ({ ...chat, chatType: 'salon' })),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return repos
}

beforeEach(() => jest.clearAllMocks())

describe('convertAutonomousRoomForOperator', () => {
  it('stops a running room, cancels its queued turns and converts it', async () => {
    const repos = reposFor({ id: CHAT, chatType: 'autonomous', runState: 'running' })
    jest.mocked(getPendingJobsForChat).mockResolvedValue([
      { id: 'turn-1', type: 'AUTONOMOUS_ROOM_TURN', status: 'PENDING' },
      { id: 'turn-2', type: 'AUTONOMOUS_ROOM_TURN', status: 'PROCESSING' },
      { id: 'mem-1', type: 'MEMORY_EXTRACTION', status: 'PENDING' },
    ] as never)

    const result = await convertAutonomousRoomForOperator(CHAT)

    expect(result).toEqual({ ok: true, converted: true })
    // The Stop control's write: stopped, with a fresh run id for the stale-run guard.
    expect(repos.chats.update).toHaveBeenCalledWith(CHAT, expect.objectContaining({ runState: 'stopped' }))
    expect(cancelJob).toHaveBeenCalledTimes(1)
    expect(cancelJob).toHaveBeenCalledWith('turn-1')
    expect(repos.chats.convertAutonomousRoomToSalon).toHaveBeenCalledWith(CHAT)
  })

  it('does nothing to an ordinary chat', async () => {
    const repos = reposFor({ id: CHAT, chatType: 'salon' })
    expect(await convertAutonomousRoomForOperator(CHAT)).toEqual({ ok: true, converted: false })
    expect(repos.chats.convertAutonomousRoomToSalon).not.toHaveBeenCalled()
  })
})

describe('ChatsRepository.convertAutonomousRoomToSalon', () => {
  it('writes chatType salon and the autonomous block of a new ordinary chat, in one update', async () => {
    const update = jest.fn(async (_id: string, data: Record<string, unknown>) => data)
    const self = { readValidForUpdate: jest.fn(async () => ({ id: CHAT, chatType: 'autonomous' })), update }
    await ChatsRepository.prototype.convertAutonomousRoomToSalon.call(self as never, CHAT)
    expect(update).toHaveBeenCalledTimes(1)
    // Every field of the block, so that a narrower write cannot leave a budget or a run behind.
    expect(update.mock.calls[0][1]).toEqual({
      chatType: 'salon',
      budgetMaxTurns: null,
      budgetMaxTokens: null,
      budgetMaxWallClockMs: null,
      budgetEstimatedSpendCapUSD: null,
      scheduleCron: null,
      scheduleFreshnessWindowMs: null,
      scheduleNextRunAt: null,
      scheduleLastRunAt: null,
      runState: null,
      currentRunId: null,
      runStateMessage: null,
      runStartedAt: null,
      runEndedAt: null,
      runPausedAt: null,
      runPausedAccumMs: null,
      runTurnsConsumed: null,
      runTokensConsumed: null,
      runSpendUSD: null,
      runMilestonesAnnounced: 0,
      runDestructiveToolsAllowed: 0,
      budgetExcludeCacheHits: 1,
      runVisibility: null,
    })
  })

  it('leaves a chat that is not an autonomous room alone', async () => {
    const update = jest.fn()
    const self = { readValidForUpdate: jest.fn(async () => ({ id: CHAT, chatType: 'salon' })), update }
    await ChatsRepository.prototype.convertAutonomousRoomToSalon.call(self as never, CHAT)
    expect(update).not.toHaveBeenCalled()
  })
})
