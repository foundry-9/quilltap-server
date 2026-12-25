/**
 * runStorytellerRound claims its round (#939). Two requests planned while the
 * round was open must not both play it, a round closed since it was planned
 * must not be reopened, and "let it lie" must not close a round just claimed.
 */

import {
  letStorytellerRoundLie,
  runStorytellerRound,
  type StorytellerPlannedTurn,
} from '../round.service'
import { getRepositories } from '@/lib/repositories/factory'
import type { StorytellerBid, StorytellerRound, StorytellerSelection } from '@/lib/schemas/storyteller.types'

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

const turns: StorytellerPlannedTurn[] = ['a', 'b'].map((id) => ({
  bid: bid(id),
  participantId: id,
  characterName: id.toUpperCase(),
  concurrent: false,
  profileKey: 'default',
}))

const openRound: StorytellerRound = {
  id: 'round-1',
  chatId: 'chat-1',
  triggerMessageId: null,
  status: 'open',
  bids: [bid('a'), bid('b')],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

const pause = () => new Promise<void>((resolve) => setImmediate(resolve))
const refused = { name: 'StorytellerRoundError', status: 409 }

describe('claiming a storyteller round', () => {
  let row: StorytellerRound
  let markClosed: jest.Mock
  let runTurn: jest.Mock
  let onTurnStart: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    row = { ...openRound }
    // The repository's contract, with a real gap between its read and its write.
    const markRunning = jest.fn(async (_id: string, selection: StorytellerSelection) => {
      const read = row
      await pause()
      if (read.status !== 'open') return null
      row = { ...row, status: 'running', selection }
      return row
    })
    markClosed = jest.fn(async (_id: string, closedReason: StorytellerRound['closedReason']) => {
      row = { ...row, status: 'closed', closedReason }
      return row
    })
    const findById = jest.fn(async () => row)
    mockGetRepositories.mockReturnValue({ storytellerRounds: { findById, markRunning, markClosed } })
    runTurn = jest.fn(async () => {
      await pause()
      return { spoke: true, yielded: false }
    })
    onTurnStart = jest.fn()
  })

  const run = () =>
    runStorytellerRound({ chatId: 'chat-1', round: openRound, turns, order: 'sequential', runTurn, onTurnStart })

  it('plays the round once when two runs overlap, and refuses the other', async () => {
    const [first, second] = await Promise.allSettled([run(), run()])

    expect(first).toMatchObject({ status: 'fulfilled', value: { ended: 'ran' } })
    expect(second).toMatchObject({ status: 'rejected', reason: refused })
    expect(runTurn.mock.calls.map(([turn]) => turn.participantId)).toEqual(['a', 'b'])
    expect(markClosed).toHaveBeenCalledTimes(1)
  })

  it('refuses a round closed since it was planned, and leaves it as it was', async () => {
    row = { ...openRound, status: 'closed', closedReason: 'let-lie' }

    await expect(run()).rejects.toMatchObject(refused)

    expect(runTurn).not.toHaveBeenCalled()
    expect(onTurnStart).not.toHaveBeenCalled()
    expect(markClosed).not.toHaveBeenCalled()
    expect(row).toMatchObject({ status: 'closed', closedReason: 'let-lie' })
  })

  it('does not let lie a round that a run has just claimed', async () => {
    const [ran, lie] = await Promise.allSettled([
      run(),
      letStorytellerRoundLie({ chatId: 'chat-1', roundId: 'round-1' }),
    ])

    expect(ran).toMatchObject({ status: 'fulfilled' })
    expect(lie).toMatchObject({ status: 'rejected', reason: refused })
    expect(markClosed.mock.calls.map(([, reason]) => reason)).toEqual(['ran'])
  })

  it('lets an open round lie', async () => {
    await letStorytellerRoundLie({ chatId: 'chat-1', roundId: 'round-1' })
    expect(row).toMatchObject({ status: 'closed', closedReason: 'let-lie' })
  })
})
