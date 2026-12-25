/**
 * A queued seat leaves the turn queue where its line is saved, whichever way
 * the turn came about.
 */

import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types'

const NOW = '2026-08-30T12:00:00.000Z'
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const [CHAT_ID, LINE, BASIL, CORA] = [1, 2, 3, 4].map(id)

async function patchAfter(line: Record<string, unknown>): Promise<Partial<ChatMetadata>> {
  const patches: Array<Partial<ChatMetadata>> = []
  const rows: unknown[] = []
  const collection = {
    insertOne: async (row: unknown) => { rows.push(row); return row },
    find: async () => rows,
    updateOne: async () => ({}),
  }
  const ops = new ChatMessagesOps({
    findById: async () => ({ id: CHAT_ID, participants: [], turnQueue: JSON.stringify([BASIL, CORA]) }) as unknown as ChatMetadata,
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
