/**
 * Who is next, as a finished turn reports it: whoever the operator has queued
 * goes before the rotation, as the chain that follows will have it. The report
 * decides whether the turn closes here, so a queue it does not see closes the
 * turn (and extracts its memories) with a character still to speak.
 */

import { calculateNextSpeaker } from '@/lib/services/chat-message/message-finalizer.service'

const seat = (id: string, controlledBy = 'llm', status = 'active') => ({
  id, type: 'CHARACTER', characterId: `c-${id}`, controlledBy, status, isActive: status === 'active', displayOrder: 0,
})
const LINES = [
  { type: 'message', id: 'm1', role: 'USER', content: 'Well?', participantId: 'ada', createdAt: '2026-01-01T10:00:00.000Z' },
  { type: 'message', id: 'm2', role: 'ASSISTANT', content: 'Quite.', participantId: 'percival', createdAt: '2026-01-01T10:01:00.000Z' },
]

/** Percival has just answered; the rotation gives the floor to Ada, whom the operator plays. */
async function next(turnQueue: string[], participants = [seat('ada', 'user'), seat('percival'), seat('inez')]) {
  const chat = {
    id: 'chat-1', chatType: 'salon', participants, impersonatingParticipantIds: [],
    spokenThisCycleParticipantIds: '["percival"]',
    cycleOrderParticipantIds: '["percival","ada","inez"]',
    turnQueue: JSON.stringify(turnQueue),
  }
  const character = (id: string) => ({ id, name: id, talkativeness: 0.5 })
  const repos = {
    chats: { getMessages: async () => LINES, findById: async () => chat, update: jest.fn() },
    characters: { findByIds: async (ids: string[]) => ids.map(character), findById: async (id: string) => character(id) },
  }
  return calculateNextSpeaker(repos as never, 'chat-1', { ...chat, turnQueue: '[]' } as never, character('c-percival') as never, { id: 'percival' }, 'ada')
}

it('follows the rotation while nobody is queued', async () => {
  expect(await next([])).toMatchObject({ nextSpeakerId: 'ada', isUsersTurn: true })
})

it('names the queued character, whose turn it is not the operator’s to take', async () => {
  expect(await next(['inez'])).toMatchObject({ nextSpeakerId: 'inez', reason: 'queue', isUsersTurn: false })
})

it('still closes the turn for a queued seat the operator plays', async () => {
  const seats = [seat('ada', 'user'), seat('percival'), seat('inez')]
  expect(await next(['ada', 'inez'], seats)).toMatchObject({ nextSpeakerId: 'ada', reason: 'queue', isUsersTurn: true })
})

it('passes over a queued character who has left the scene', async () => {
  const seats = [seat('ada', 'user'), seat('percival'), seat('inez', 'llm', 'absent')]
  expect(await next(['inez'], seats)).toMatchObject({ nextSpeakerId: 'ada', isUsersTurn: true })
})
