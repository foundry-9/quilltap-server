/**
 * runStorytellerRound — one failing turn (#686). A speaking turn that throws
 * must not skip the speakers after it, and the round must still close rather
 * than stay `running` until the next post supersedes it.
 */

import { runStorytellerRound, type StorytellerPlannedTurn } from '../round.service'
import { getRepositories } from '@/lib/repositories/factory'
import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/chat/turn-control', () => ({ isCurrentTurnStopped: jest.fn(() => false) }))

const mockGetRepositories = getRepositories as jest.Mock

function bid(participantId: string): StorytellerBid {
  return {
    participantId,
    characterId: `char-${participantId}`,
    characterName: participantId.toUpperCase(),
    status: 'bid',
    tier: 'act',
    statedTier: 'act',
    tierRaised: false,
    tools: [],
    talkativeness: 0.5,
    silent: false,
  }
}

function turn(participantId: string): StorytellerPlannedTurn {
  return {
    bid: bid(participantId),
    participantId,
    characterName: participantId.toUpperCase(),
    concurrent: false,
    profileKey: 'default',
  }
}

const round: StorytellerRound = {
  id: 'round-1',
  chatId: 'chat-1',
  triggerMessageId: null,
  status: 'open',
  bids: [bid('a'), bid('b')],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

describe('runStorytellerRound when a turn throws', () => {
  let markClosed: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    markClosed = jest.fn(async () => null)
    mockGetRepositories.mockReturnValue({
      storytellerRounds: { markRunning: jest.fn(async () => ({ ...round, status: 'running' })), markClosed },
    })
  })

  it('runs the next speaker and closes the round', async () => {
    const ran: string[] = []
    const onTurnEnd = jest.fn()
    const result = await runStorytellerRound({
      chatId: 'chat-1',
      round,
      turns: [turn('a'), turn('b')],
      order: 'sequential',
      runTurn: async (t) => {
        ran.push(t.participantId)
        if (t.participantId === 'a') throw new Error('No seat for that participant')
        return { spoke: true, yielded: false, messageId: 'm-b' }
      },
      onTurnEnd,
    })

    expect(ran).toEqual(['a', 'b'])
    expect(onTurnEnd).toHaveBeenCalledTimes(2)
    expect(onTurnEnd.mock.calls[0][2]).toMatchObject({ spoke: false, yielded: false })
    expect(result.ended).toBe('ran')
    expect(result.lastOutcome).toMatchObject({ messageId: 'm-b' })
    expect(markClosed).toHaveBeenCalledWith('round-1', 'ran', expect.anything())
  })

  it('closes the round even when a stream callback throws', async () => {
    await expect(runStorytellerRound({
      chatId: 'chat-1',
      round,
      turns: [turn('a')],
      order: 'sequential',
      runTurn: async () => ({ spoke: true, yielded: false }),
      onTurnStart: () => { throw new Error('stream closed') },
    })).rejects.toThrow('stream closed')
    expect(markClosed).toHaveBeenCalledWith('round-1', 'ran', expect.anything())
  })
})
