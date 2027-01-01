/**
 * runStorytellerRound — one failing turn (#686). A speaking turn that throws
 * must not skip the speakers after it, and the round must still close rather
 * than stay `running` until the next post supersedes it. What earlier speakers
 * said still gets its after-round work, whoever came last.
 */

import { runStorytellerRound, type StorytellerPlannedTurn, type StorytellerTurnOutcome } from '../round.service'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/chat/turn-control', () => ({ isCurrentTurnStopped: jest.fn(() => false) }))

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

let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  repos = useFakeRepositories({
    storytellerRounds: {
      markRunning: async () => ({ ...round, status: 'running' }),
      markClosed: async () => ({ ...round, status: 'closed' }),
    },
  })
})

describe('runStorytellerRound when a turn throws', () => {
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
    expect(result.spoke).toBe(true)
    expect(repos.mocks.storytellerRounds.markClosed).toHaveBeenCalledWith('round-1', 'ran', expect.anything())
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
    expect(repos.mocks.storytellerRounds.markClosed).toHaveBeenCalledWith('round-1', 'ran', expect.anything())
  })
})

describe('what a round leaves for the work after it', () => {
  type Housekeeping = NonNullable<StorytellerTurnOutcome['sceneTrackingContext']>
  const contextOf = (id: string) => ({ connectionProfile: { id: `profile-${id}` }, memoryChatSettings: {}, characterIds: [id] }) as unknown as Housekeeping
  const line = (id: string): StorytellerTurnOutcome => ({ spoke: true, yielded: false, messageId: `m-${id}`, sceneTrackingContext: contextOf(id) })
  const silent: StorytellerTurnOutcome = { spoke: false, yielded: false, messageId: null }

  const play = (answers: Record<string, () => Promise<StorytellerTurnOutcome>>, concurrent = false) => runStorytellerRound({
    chatId: 'chat-1',
    round,
    turns: Object.keys(answers).map((id) => ({ ...turn(id), concurrent })),
    order: concurrent ? 'simultaneous' : 'sequential',
    runTurn: (t) => answers[t.participantId](),
  })

  const LAST_TURNS: Array<[string, () => Promise<StorytellerTurnOutcome>]> = [
    ['fails', async () => { throw new Error('The provider did not answer') }],
    ['passes, or is stopped before a word', async () => silent],
    ['yields', async () => ({ ...silent, yielded: true })],
    ['only uses tools', async () => ({ spoke: true, yielded: false, messageId: 'm-tool' })],
  ]

  it.each(LAST_TURNS)('is the line before, when the last seat %s', async (_name, last) => {
    expect(await play({ a: async () => line('a'), b: last })).toMatchObject({ spoke: true, housekeeping: contextOf('a') })
  })

  it.each(LAST_TURNS)('is the other seat’s line, when of two answering at once the slower %s', async (_name, last) => {
    const slower = async () => {
      await new Promise((resolve) => setImmediate(resolve))
      return last()
    }
    expect(await play({ a: async () => line('a'), b: slower }, true)).toMatchObject({ spoke: true, housekeeping: contextOf('a') })
  })

  it('is the last line of several', async () => {
    expect(await play({ a: async () => line('a'), b: async () => line('b') })).toMatchObject({ housekeeping: contextOf('b') })
  })

  it('is nothing when nobody spoke', async () => {
    const result = await play({ a: async () => silent })
    expect(result.spoke).toBe(false)
    expect(result.housekeeping).toBeUndefined()
  })

  it('is still answered when the round cannot be closed', async () => {
    repos.failWrite('storytellerRounds', 'markClosed')
    expect(await play({ a: async () => line('a') })).toMatchObject({ ended: 'ran', housekeeping: contextOf('a') })
  })
})
