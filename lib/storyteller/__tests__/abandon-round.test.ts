/**
 * A new post closes every round the chat still has open, not only the newest
 * (#1071): one that could not be read back used to stay `open` behind the rest.
 */

import { abandonStorytellerRound, openStorytellerRound } from '../round.service'
import { getRepositories } from '@/lib/repositories/factory'
import { publishRealtime } from '@/lib/realtime/bus'
import type { StorytellerRound } from '@/lib/schemas/storyteller.types'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/chat/turn-manager/room-characters', () => ({ loadRoomCharacters: jest.fn(async () => new Map()) }))
jest.mock('@/lib/chat/speaker-names', () => ({ loadSpeakerNames: jest.fn(async () => new Map()), nameInForce: jest.fn() }))

const mockGetRepositories = getRepositories as jest.Mock

const roundRow = (id: string, createdAt: string): StorytellerRound => ({
  id,
  chatId: 'chat-1',
  status: 'open',
  bids: [],
  createdAt,
  updatedAt: createdAt,
})

describe('closing the rounds a chat left open', () => {
  let rows: StorytellerRound[]

  beforeEach(() => {
    jest.clearAllMocks()
    rows = [roundRow('round-2', '2026-12-01T01:00:00.000Z'), roundRow('round-1', '2026-12-01T00:00:00.000Z')]
    mockGetRepositories.mockReturnValue({
      chats: { findById: jest.fn(async () => ({ id: 'chat-1', participants: [], impersonatingParticipantIds: [] })) },
      storytellerRounds: {
        findUnclosedForChat: jest.fn(async () => rows.filter((row) => row.status !== 'closed')),
        findById: jest.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
        markClosed: jest.fn(async (id: string, closedReason: StorytellerRound['closedReason']) => {
          rows = rows.map((row) => (row.id === id ? { ...row, status: 'closed', closedReason } : row))
        }),
        create: jest.fn(async (data: Partial<StorytellerRound>) => {
          const created = { ...roundRow('round-3', '2026-12-01T02:00:00.000Z'), ...data }
          rows = [created, ...rows]
          return created
        }),
      },
    })
  })

  it('supersedes them all when a new round opens, leaving only the new one open', async () => {
    const opened = await openStorytellerRound({ chatId: 'chat-1', userId: 'user-1', triggerMessageId: null })

    expect(opened).toMatchObject({ id: 'round-3', status: 'open' })
    expect(rows.map(({ id, status, closedReason }) => [id, status, closedReason])).toEqual([
      ['round-3', 'open', null],
      ['round-2', 'closed', 'superseded'],
      ['round-1', 'closed', 'superseded'],
    ])
  })

  it('closes them all as abandoned with one announcement, and is silent when there are none', async () => {
    await abandonStorytellerRound('chat-1')
    expect(rows.map((row) => row.closedReason)).toEqual(['abandoned', 'abandoned'])
    expect(publishRealtime).toHaveBeenCalledTimes(1)

    await abandonStorytellerRound('chat-1')
    expect(publishRealtime).toHaveBeenCalledTimes(1)
  })
})
