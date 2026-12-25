/**
 * The turn queue as the turn actions keep it: a list, in the order queued,
 * which only Dequeue and the characters' own turns shorten.
 */

import { computeTurnQueueAfterMessage } from '@/lib/chat/turn-manager'
import { getRepositories } from '@/lib/repositories/factory'
import { handleTurnAction, type TurnActionKind } from '@/server/routes/v1/chats/[id]/actions/turn'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/chat/speaker-names', () => ({ loadSpeakerNames: async () => new Map(), nameInForce: () => undefined }))
jest.mock('@/lib/characters/outward/seat-names', () => ({ loadSeatNameTerms: async () => null }))
jest.mock('@/lib/services/host-notifications/writer', () => ({ postHostTurnPassAnnouncement: jest.fn() }))

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
/** The operator's seat, and three characters. */
const OPERATOR = id(1), BASIL = id(2), CORA = id(3), DELL = id(4)
const seat = (seatId: string, controlledBy = 'llm', status = 'active') => ({
  id: seatId, type: 'CHARACTER', characterId: `character-${seatId}`, controlledBy, status, isActive: status === 'active',
})

function room() {
  const chat: Record<string, any> = {
    id: 'chat-1', participants: [seat(OPERATOR, 'user'), seat(BASIL), seat(CORA), seat(DELL)], turnQueue: '[]',
    spokenThisCycleParticipantIds: '[]', cycleOrderParticipantIds: JSON.stringify([DELL, CORA, BASIL, OPERATOR]), impersonatingParticipantIds: [],
  }
  const characters = chat.participants.map((p: { characterId: string }) => ({ id: p.characterId, name: p.characterId, talkativeness: 0.5 }))
  const repos = {
    chats: {
      getMessages: async () => [],
      findById: async () => ({ ...chat }),
      update: async (_id: string, changes: object) => Object.assign(chat, changes),
    },
    characters: {
      findById: async (characterId: string) => characters.find((c: { id: string }) => c.id === characterId),
      findByIds: async () => characters,
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  /** `asRead` is the chat as the route read it, before what happened since. */
  const act = async (kind: TurnActionKind, participantId?: string, asRead: object = { ...chat }) => {
    const req = new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(participantId ? { participantId } : {}) })
    return (await handleTurnAction(req, 'chat-1', asRead as never, { repos } as never, kind)).json() as Promise<any>
  }
  return { chat, act, queue: () => JSON.parse(chat.turnQueue) }
}

it('queues one after another, and says each one’s place', async () => {
  const { act, queue } = room()
  await act('queue', BASIL)
  const answer = await act('queue', CORA)
  expect(queue()).toEqual([BASIL, CORA])
  expect(answer.state.queue).toEqual([BASIL, CORA])
  expect(answer.participant.queuePosition).toBe(2)
  expect(answer.turn.nextSpeakerId).toBe(BASIL)
})

it('takes out only the one dequeued', async () => {
  const { act, queue } = room()
  for (const who of [BASIL, CORA, DELL]) await act('queue', who)
  await act('dequeue', CORA)
  expect(queue()).toEqual([BASIL, DELL])
  await act('dequeue', CORA)
  expect(queue()).toEqual([BASIL, DELL])
})

it('keeps the queue through a Skip, and gives the floor to its first', async () => {
  const { act, queue } = room()
  await act('queue', BASIL)
  await act('queue', CORA)
  const answer = await act('skipUserTurn', OPERATOR)
  expect(queue()).toEqual([BASIL, CORA])
  expect(answer.turn.nextSpeakerId).toBe(BASIL)
})

it('takes a queued seat of the operator’s out when they skip it', async () => {
  const { act, queue } = room()
  await act('queue', OPERATOR)
  await act('queue', BASIL)
  const answer = await act('skipUserTurn', OPERATOR)
  expect(queue()).toEqual([BASIL])
  expect(answer.turn.nextSpeakerId).toBe(BASIL)
})

it('says who is next by the queue, and passes over a seat that has left the scene', async () => {
  const { chat, act } = room()
  chat.turnQueue = JSON.stringify([BASIL, CORA])
  chat.participants[1] = seat(BASIL, 'llm', 'absent')
  const answer = await act('query')
  expect(answer.state.queue).toEqual([CORA])
  expect(answer.turn).toMatchObject({ nextSpeakerId: CORA, reason: 'queue' })
})

it('adds to the queue as it is now, not as it was when the request began', async () => {
  const { chat, act, queue } = room()
  chat.turnQueue = JSON.stringify([BASIL, CORA])
  const asRead = { ...chat }
  // Basil’s turn came while the request was being answered.
  chat.turnQueue = JSON.stringify([CORA])
  await act('queue', DELL, asRead)
  expect(queue()).toEqual([CORA, DELL])
})

describe('a character’s turn takes it out of the queue', () => {
  const line = (more: object = {}) => ({ type: 'message', role: 'ASSISTANT', participantId: BASIL, ...more }) as never
  const queued = JSON.stringify([BASIL, CORA])

  it('when its line is saved', () => {
    expect(computeTurnQueueAfterMessage(line(), queued)).toBe(JSON.stringify([CORA]))
  })

  it('and by nothing else: a whisper, a staff note, a line of somebody not queued, a regenerated line', () => {
    expect(computeTurnQueueAfterMessage(line({ targetParticipantIds: [CORA] }), queued)).toBeNull()
    expect(computeTurnQueueAfterMessage(line({ participantId: null, systemSender: 'host' }), queued)).toBeNull()
    expect(computeTurnQueueAfterMessage(line({ participantId: DELL }), queued)).toBeNull()
    expect(computeTurnQueueAfterMessage(line({ swipeGroupId: 'g', swipeIndex: 1 }), queued)).toBeNull()
  })
})
