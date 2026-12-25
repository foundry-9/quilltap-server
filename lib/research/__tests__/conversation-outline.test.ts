/**
 * `lookup_conversations` with one conversation named: a reply that was
 * regenerated counts once, as it does in `read_messages`, so the index the
 * outline gives a line is its offset there.
 */

const mockChats = { findById: jest.fn(), getMessages: jest.fn() }

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => ({ chats: mockChats }) }))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  loadSpeakerNames: async () => new Map([['p-1', 'Wilhelmina']]),
}))

import { executeReadMessagesTool } from '@/lib/tools/handlers/brahma-lookup-handler'
import { lookupConversations } from '../records'

const CHAT_ID = '11111111-1111-4111-8111-111111111111'
const line = (id: string, extra: object = {}) => ({
  type: 'message', id, role: 'ASSISTANT', content: `Line ${id}`, participantId: 'p-1', createdAt: '2026-01-01T10:00:00.000Z', ...extra,
})
// Two spoken lines, a reply rolled four times, then nine more: twelve spoken lines.
const messages = [
  line('a'), line('b'),
  ...[0, 1, 2, 3].map((n) => line(`roll-${n}`, { swipeGroupId: 'g', swipeIndex: n })),
  ...['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map((id) => line(id)),
]

it('outlines the lines read_messages counts, a regenerated reply once', async () => {
  mockChats.findById.mockResolvedValue({ id: CHAT_ID, title: 'The Ferry', chatType: 'salon', createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:00:00.000Z', participants: [] })
  mockChats.getMessages.mockResolvedValue(messages)

  const outline = await lookupConversations({ conversation: CHAT_ID })
  if (!outline.ok) throw new Error('refused')
  expect(outline.text).toContain('; 12 spoken lines;')
  expect(outline.text.match(/#\d+ .*/g)).toEqual([
    expect.stringMatching(/^#0 .*Line a$/),
    expect.stringMatching(/^#10 .*Line j$/),
  ])

  const read = await executeReadMessagesTool({ conversation_id: CHAT_ID, offset: 10, count: 1 }, { userId: 'u' } as never)
  expect(read).toMatchObject({ success: true, messages: [{ index: 10, messageId: 'j' }] })
})
