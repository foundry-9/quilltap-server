/** The Salon's messages as the turn rules read them. */

import { toTurnEvents } from '@/lib/ui/salon/turn-events'
import type { Message } from '@/lib/ui/salon/types'

const message = (over: Partial<Message>) => ({ id: 'm-1', role: 'ASSISTANT', content: 'Good evening.', createdAt: '2026-01-01T00:00:00.000Z', ...over }) as Message

it('carries what decides a turn: the speaker, whom it was said to, the Staff and silence', () => {
  const [event] = toTurnEvents([
    message({
      participantId: 'p-1',
      targetParticipantIds: ['p-2'],
      systemSender: 'host',
      systemKind: 'turn-pass',
      hostEvent: { kind: 'x' },
      isSilentMessage: true,
      attachments: [{ id: 'a-1' }, { id: 'a-2' }],
    } as unknown as Partial<Message>),
  ])
  expect(event).toEqual({
    type: 'message',
    id: 'm-1',
    role: 'ASSISTANT',
    content: 'Good evening.',
    createdAt: '2026-01-01T00:00:00.000Z',
    participantId: 'p-1',
    targetParticipantIds: ['p-2'],
    systemSender: 'host',
    systemKind: 'turn-pass',
    hostEvent: { kind: 'x' },
    isSilentMessage: true,
    attachments: ['a-1', 'a-2'],
  })
})

it('reads what a message leaves out as none, and keeps the order', () => {
  const events = toTurnEvents([message({}), message({ id: 'm-2' })])
  expect(events.map((event) => event.id)).toEqual(['m-1', 'm-2'])
  expect(events[0]).toMatchObject({ targetParticipantIds: null, systemSender: null, systemKind: null, hostEvent: null, attachments: [] })
})
