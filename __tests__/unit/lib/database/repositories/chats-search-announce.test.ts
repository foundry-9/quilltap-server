/**
 * Search-and-replace is the one message-writing path outside the funnel.
 *
 * `ChatSearchReplaceOps.replaceInMessages` rewrites `chat_messages` rows
 * directly — it does not go through add/update/delete — so nothing in
 * `ChatMessagesOps` sees it happen. Without an explicit announcement the
 * transcript counter would not move and the realtime hint would never fly, so
 * an open Salon would go on being told "unchanged" while every line it is
 * displaying had its text rewritten underneath it.
 *
 * Design of record: docs/developer/features/complete/salon-realtime-transcript.md
 */

import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import { ChatSearchReplaceOps } from '@/lib/database/repositories/chats-search.ops'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'
import type { ChatMetadata } from '@/lib/schemas/types'

const publishRealtime = jest.fn()
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => publishRealtime(...args),
}))

const NOW = '2026-09-11T12:49:25.818Z'
const CHAT_ID = '00000000-0000-4000-8000-00000000c0a7'

let chatRowWrites: Array<Record<string, unknown>>

function makeOps(messages: Array<Record<string, unknown>>) {
  chatRowWrites = []
  publishRealtime.mockClear()

  const messagesCollection = {
    insertOne: jest.fn(async () => ({})),
    find: jest.fn(async () => messages),
    findOne: jest.fn(async () => null),
    updateOne: jest.fn(async () => ({})),
    deleteOne: jest.fn(async () => 1),
    deleteMany: jest.fn(async () => 1),
  }

  const chatCollection = {
    updateOne: jest.fn(async (_filter: unknown, update: Record<string, unknown>) => {
      chatRowWrites.push(update)
      return {}
    }),
  }

  const ctx: ChatOpsContext = {
    findById: jest.fn(async () => ({ id: CHAT_ID, participants: [] }) as unknown as ChatMetadata),
    update: jest.fn(async () => null),
    getCollection: jest.fn(async () => chatCollection as never),
    getMessagesCollection: jest.fn(async () => messagesCollection as never),
    generateId: () => '00000000-0000-4000-8000-000000000abc',
    getCurrentTimestamp: () => NOW,
  }

  return new ChatSearchReplaceOps(ctx, new ChatMessagesOps(ctx))
}

function msg(content: string, id = '00000000-0000-4000-8000-000000000001') {
  return { type: 'message', id, role: 'ASSISTANT', content, createdAt: NOW }
}

describe('replaceInMessages announces the transcript change', () => {
  it('bumps the counter and publishes when text was replaced', async () => {
    const ops = makeOps([msg('the orchard was quiet')])

    const replaced = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour')

    expect(replaced.spoken).toEqual({ messages: 1, occurrences: 1 })
    expect(replaced.staff).toEqual({ messages: 0, occurrences: 0 })
    expect(chatRowWrites).toEqual([{ $inc: { transcriptVersion: 1 } }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('says nothing when no message matched', async () => {
    const ops = makeOps([msg('the orchard was quiet')])

    const replaced = await ops.replaceInMessages(CHAT_ID, 'conservatory', 'arbour')

    expect(replaced.spoken.messages + replaced.staff.messages).toBe(0)
    expect(chatRowWrites).toEqual([])
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

describe('which rows a replace rewrites', () => {
  const STAFF_ID = '00000000-0000-4000-8000-000000000002'
  const TOOL_ID = '00000000-0000-4000-8000-000000000003'

  function rows() {
    return [
      msg('the orchard was quiet'),
      { ...msg('The orchard is open!', STAFF_ID), systemSender: 'host', opaqueContent: 'Location open: orchard' },
      { ...msg('{"tool":"doc_read","result":"orchard"}', TOOL_ID), role: 'TOOL' },
    ]
  }

  async function writesOf(ops: ChatSearchReplaceOps, run: () => Promise<unknown>) {
    await run()
    const collection = await (ops as unknown as { ctx: ChatOpsContext }).ctx.getMessagesCollection()
    return (collection.updateOne as jest.Mock).mock.calls.map(([filter, update]) => [filter.id, update.$set])
  }

  it('rewrites a staff line with its persona-free twin, and never a tool record', async () => {
    const ops = makeOps(rows())

    const writes = await writesOf(ops, () => ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour'))

    expect(writes).toEqual([
      ['00000000-0000-4000-8000-000000000001', { content: 'the arbour was quiet' }],
      [STAFF_ID, { content: 'The arbour is open!', opaqueContent: 'Location open: arbour' }],
    ])
  })

  it('reports each class apart and honours the classes it is given', async () => {
    const ops = makeOps(rows())

    const counts = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour', { classes: ['staff'] })

    expect(counts.spoken).toEqual({ messages: 0, occurrences: 0 })
    expect(counts.staff).toEqual({ messages: 1, occurrences: 2 })
  })

  it('matches by the options it is given', async () => {
    const ops = makeOps([msg('Orchard, orchards, orchard')])

    const counts = await ops.replaceInMessages(CHAT_ID, 'ORCHARD', 'arbour', {
      match: { caseSensitive: false, wholeWord: true },
    })

    expect(counts.spoken).toEqual({ messages: 1, occurrences: 2 })
  })

  it('counts with the same rule it writes by', async () => {
    const ops = makeOps(rows())
    expect(await ops.countMessagesWithText(CHAT_ID, 'orchard')).toBe(2)
    expect(await ops.countMessagesWithText(CHAT_ID, 'orchard', { classes: ['spoken'] })).toBe(1)
  })
})
