/**
 * What saving a line does to whose turn it is: a queued seat leaves the turn
 * queue, however the turn came about, and the round counts the speaker, unless
 * the line is only a new version of one already said.
 */

import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types'

const NOW = '2026-08-30T12:00:00.000Z'
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const [CHAT_ID, LINE, BASIL, CORA, WRITER, GROUP] = [1, 2, 3, 4, 5, 6].map(id)

async function patchAfter(line: Record<string, unknown>, chat: Record<string, unknown> = {}): Promise<Partial<ChatMetadata>> {
  const patches: Array<Partial<ChatMetadata>> = []
  const rows: unknown[] = []
  const collection = {
    insertOne: async (row: unknown) => { rows.push(row); return row },
    countDocuments: async () => rows.length,
    updateOne: async () => ({}),
  }
  const ops = new ChatMessagesOps({
    findById: async () => ({ id: CHAT_ID, participants: [], turnQueue: JSON.stringify([BASIL, CORA]), ...chat }) as unknown as ChatMetadata,
    readValidForUpdate: async () => null,
    update: async (_id: string, patch: Partial<ChatMetadata>) => { patches.push(patch); return null },
    getCollection: async () => collection as never,
    getMessagesCollection: async () => collection as never,
    generateId: () => LINE,
    getCurrentTimestamp: () => NOW,
  } as ChatOpsContext)
  await ops.addMessage(CHAT_ID, { type: 'message', id: LINE, role: 'ASSISTANT', content: 'At last.', createdAt: NOW, ...line } as unknown as ChatEvent)
  expect(patches).toHaveLength(1)
  return patches[0]
}

it('takes the speaker out and leaves the rest', async () => {
  expect((await patchAfter({ participantId: BASIL })).turnQueue).toBe(JSON.stringify([CORA]))
})

it('leaves the queue alone for a line that is nobody’s turn', async () => {
  expect(await patchAfter({ systemSender: 'host' })).not.toHaveProperty('turnQueue')
})

describe('a round under way, with Basil still owed his turn', () => {
  const seat = (seatId: string) => ({ id: seatId, type: 'CHARACTER', characterId: seatId, status: 'active', isActive: true })
  const round = {
    participants: [BASIL, CORA, WRITER].map(seat),
    spokenThisCycleParticipantIds: JSON.stringify([CORA]),
    cycleOrderParticipantIds: JSON.stringify([BASIL, WRITER]),
  }

  it('does not spend his turn on a regenerated version of an earlier line', async () => {
    const patch = await patchAfter({ participantId: BASIL, swipeGroupId: GROUP, swipeIndex: 1 }, round)
    expect(patch).not.toHaveProperty('spokenThisCycleParticipantIds')
    expect(patch).not.toHaveProperty('cycleOrderParticipantIds')
    expect(patch).not.toHaveProperty('turnQueue')
  })

  it.each([
    ['a new line', {}],
    ['the original of a swipe group', { swipeGroupId: GROUP, swipeIndex: 0 }],
  ])('counts %s', async (_name, swipe) => {
    const patch = await patchAfter({ participantId: BASIL, ...swipe }, round)
    expect(patch.spokenThisCycleParticipantIds).toBe(JSON.stringify([CORA, BASIL]))
    expect(patch.cycleOrderParticipantIds).toBe(JSON.stringify([WRITER]))
  })
})
